//! Picker and indexed media use separate, session-only opaque grants.
use serde::Serialize;
#[cfg(feature = "stage1")]
use std::path::Component;
use std::{
    collections::HashMap,
    fs::File,
    io::{self, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::UNIX_EPOCH,
};

pub(crate) mod thumbs;
use tauri::{
    http::{header::*, Method, Request, Response, StatusCode},
    Manager, State, WebviewWindow,
};
use uuid::Uuid;

const FORMATS: &[(&str, &str)] = &[
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("png", "image/png"),
    ("webp", "image/webp"),
    ("gif", "image/gif"),
    ("bmp", "image/bmp"),
    ("avif", "image/avif"),
    ("heic", "image/heic"),
    ("mp4", "video/mp4"),
    ("m4v", "video/mp4"),
    ("mov", "video/quicktime"),
    ("webm", "video/webm"),
    ("ogv", "video/ogg"),
    ("mkv", "video/x-matroska"),
    ("mp3", "audio/mpeg"),
    ("wav", "audio/wav"),
    ("ogg", "audio/ogg"),
    ("m4a", "audio/mp4"),
    ("flac", "audio/flac"),
    ("aac", "audio/aac"),
    ("opus", "audio/ogg"),
];

// Tauri's protocol responder takes an owned buffer per response. Chromium uses
// open-ended byte requests for audio/video. Avoid ever buffering a full movie.
const CHUNK: u64 = 2 * 1024 * 1024;
const MAX_IMAGE: u64 = 128 * 1024 * 1024;
const MAX_THUMB_FALLBACK: u64 = 8 * 1024 * 1024;
const CAMERA_PREVIEW_PX: u32 = 4096;
const MAX_EXPORT_BYTES: usize = 128 * 1024 * 1024;

#[derive(Clone)]
struct Source {
    path: PathBuf,
    mime: &'static str,
    #[cfg(feature = "stage1")]
    stamp: Option<FileStamp>,
}

#[derive(Default)]
struct Registry {
    sources: HashMap<String, Source>,
    #[cfg(feature = "stage1")]
    indexed: HashMap<PathBuf, String>,
    #[cfg(feature = "stage1")]
    covers: HashMap<String, Arc<crate::library::ListedCover>>,
    #[cfg(feature = "stage1")]
    cover_ids: HashMap<(PathBuf, Option<String>), String>,
}

#[derive(Clone, Default)]
pub(crate) struct Library {
    registry: Arc<Mutex<Registry>>,
    batch_export_dirs: Arc<Mutex<HashMap<String, PathBuf>>>,
    thumb_pipeline: Arc<thumbs::ThumbPipeline>,
    thumb_dir: Arc<OnceLock<PathBuf>>,
}

impl Library {
    fn ensure_thumb_dir<R: tauri::Runtime>(&self, app: &tauri::AppHandle<R>) {
        let _ = self.thumb_dir.get_or_init(|| {
            app.path()
                .app_local_data_dir()
                .map(|dir| {
                    dir.join(if cfg!(feature = "stage1") {
                        "library"
                    } else {
                        "P04"
                    })
                    .join("thumbs")
                })
                .unwrap_or_else(|_| std::env::temp_dir().join("rhine-thumbs"))
        });
    }

    fn effective_thumb_dir(&self) -> PathBuf {
        self.thumb_dir
            .get()
            .cloned()
            .unwrap_or_else(|| std::env::temp_dir().join("rhine-thumbs"))
    }
}

#[cfg(feature = "stage1")]
pub(crate) fn thumb_url(full_url: &str, width: u32) -> String {
    if let Some((prefix, id)) = full_url.rsplit_once('/') {
        format!("{prefix}/thumb/{id}?w={width}")
    } else {
        full_url.to_owned()
    }
}

#[cfg(feature = "stage1")]
#[derive(Clone, PartialEq)]
struct FileStamp {
    volume: u64,
    index: u64,
    size: u64,
    modified: std::time::SystemTime,
}

#[cfg(feature = "stage1")]
impl FileStamp {
    fn read(file: &File) -> io::Result<Self> {
        let meta = file.metadata()?;
        #[cfg(windows)]
        let (volume, index) = {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::Storage::FileSystem::{
                GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
            };
            let mut info = BY_HANDLE_FILE_INFORMATION::default();
            // The live File owns the handle for this call.
            if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
                return Err(io::Error::last_os_error());
            }
            (
                u64::from(info.dwVolumeSerialNumber),
                u64::from(info.nFileIndexHigh) << 32 | u64::from(info.nFileIndexLow),
            )
        };
        #[cfg(unix)]
        let (volume, index) = {
            use std::os::unix::fs::MetadataExt;
            (meta.dev(), meta.ino())
        };
        if !meta.is_file() || index == 0 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(Self {
            volume,
            index,
            size: meta.len(),
            modified: meta.modified()?,
        })
    }
}

/// Only indexed paths relative to the user-selected root are eligible.
#[cfg(feature = "stage1")]
pub(crate) fn checked_path(root: &Path, relative: &Path) -> Result<PathBuf, String> {
    fn unlinked(path: &Path) -> Result<std::fs::Metadata, String> {
        let meta = path.symlink_metadata().map_err(|_| "媒体不可用")?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return Err("不允许重解析点".into());
            }
        }
        if meta.is_symlink() {
            return Err("不允许目录或文件链接".into());
        }
        Ok(meta)
    }
    if !root.is_absolute() || !unlinked(root)?.is_dir() {
        return Err("媒体根目录不可用".into());
    }
    let mut path = root.to_owned();
    let mut file = false;
    for component in relative.components() {
        let Component::Normal(name) = component else {
            return Err("媒体路径越界".into());
        };
        #[cfg(windows)]
        if name.to_string_lossy().contains(':') {
            return Err("不允许备用数据流".into());
        }
        path.push(name);
        file = unlinked(&path)?.is_file();
    }
    if !file {
        return Err("缺少媒体文件".into());
    }
    Ok(path)
}

fn media_type(path: &std::path::Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?;
    FORMATS
        .iter()
        .find(|(e, _)| e.eq_ignore_ascii_case(ext))
        .map(|(_, mime)| *mime)
}

#[cfg(feature = "stage1")]
fn indexed_mime(path: &Path) -> Option<&'static str> {
    media_type(path).or_else(|| {
        match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
            "tif" | "tiff" => Some("image/tiff"),
            "dng" => Some("image/x-adobe-dng"),
            "cr2" => Some("image/x-canon-cr2"),
            "cr3" => Some("image/x-canon-cr3"),
            "nef" => Some("image/x-nikon-nef"),
            "arw" => Some("image/x-sony-arw"),
            "raf" => Some("image/x-fuji-raf"),
            "avi" => Some("video/x-msvideo"),
            "wmv" => Some("video/x-ms-wmv"),
            _ => None,
        }
    })
}

#[cfg(feature = "stage1")]
impl Library {
    pub(crate) fn listed_cover(&self, cover: crate::library::ListedCover) -> Option<String> {
        let key = cover.cache_key();
        let mut files = self.registry.lock().ok()?;
        let id = if let Some(id) = files.cover_ids.get(&key).cloned() {
            if key.1.is_some() || files.covers.get(&id).is_some_and(|old| **old == cover) {
                id
            } else {
                files.covers.remove(&id);
                format!("cover-{}", Uuid::new_v4())
            }
        } else {
            format!("cover-{}", Uuid::new_v4())
        };
        files.cover_ids.insert(key, id.clone());
        files.covers.insert(id.clone(), Arc::new(cover));
        let base = if cfg!(any(windows, target_os = "android")) {
            "http://rhine-media.localhost"
        } else {
            "rhine-media://localhost"
        };
        Some(format!("{base}/thumb/{id}?w={}", thumbs::THUMB_COVER_PX))
    }

    fn thumbnail_source(&self, id: &str) -> Option<Source> {
        // Release the registry lock before performing any filesystem work.
        let cover = {
            let files = self.registry.lock().ok()?;
            if let Some(source) = files.sources.get(id) {
                return Some(source.clone());
            }
            files.covers.get(id)?.clone()
        };
        let (path, file) = cover.resolve()?;
        Some(Source {
            mime: indexed_mime(&path)?,
            path,
            stamp: Some(FileStamp::read(&file).ok()?),
        })
    }

    /// The caller has checked this open file against the indexed asset. Only the
    /// stamp survives the call, so large cases do not hold thousands of handles.
    pub(crate) fn authorize_file(
        &self,
        root: &Path,
        relative: &Path,
        file: &File,
    ) -> Result<(String, &'static str), String> {
        let path = checked_path(root, relative)?;
        let mime = indexed_mime(&path).ok_or("不支持的媒体类型")?;
        let stamp = FileStamp::read(file).map_err(|_| "无法识别媒体文件")?;
        let mut registry = self.registry.lock().map_err(|_| "媒体目录不可用")?;
        // Use the same scheme mapping as convertFileSrc under Stage1.json.
        let url = |id: &str| {
            if cfg!(any(windows, target_os = "android")) {
                format!("http://rhine-media.localhost/{id}")
            } else {
                format!("rhine-media://localhost/{id}")
            }
        };
        if let Some(id) = registry.indexed.get(&path).cloned() {
            if registry.sources.get(&id).and_then(|s| s.stamp.as_ref()) == Some(&stamp) {
                return Ok((url(&id), mime));
            }
            registry.sources.remove(&id);
        }
        let id = format!("lib-{}", Uuid::new_v4());
        registry.indexed.insert(path.clone(), id.clone());
        registry.sources.insert(
            id.clone(),
            Source {
                path,
                mime,
                stamp: Some(stamp),
            },
        );
        Ok((url(&id), mime))
    }

    pub(crate) fn authorize_cached_cover(&self, path: &Path) -> Result<(String, &'static str), String> {
        if !path.is_file() {
            return Err("缓存封面不可用".into());
        }
        let mime = media_type(path).ok_or("不支持的封面格式")?;
        let file = File::open(path).map_err(|_| "无法打开缓存封面")?;
        let stamp = FileStamp::read(&file).map_err(|_| "无法识别缓存封面")?;
        let mut registry = self.registry.lock().map_err(|_| "媒体目录不可用")?;
        let url = |id: &str| {
            if cfg!(any(windows, target_os = "android")) {
                format!("http://rhine-media.localhost/{id}")
            } else {
                format!("rhine-media://localhost/{id}")
            }
        };
        let key_path = path.to_path_buf();
        if let Some(id) = registry.indexed.get(&key_path).cloned() {
            if registry.sources.get(&id).and_then(|s| s.stamp.as_ref()) == Some(&stamp) {
                return Ok((url(&id), mime));
            }
            registry.sources.remove(&id);
        }
        let id = format!("lib-{}", Uuid::new_v4());
        registry.indexed.insert(key_path, id.clone());
        registry.sources.insert(
            id.clone(),
            Source {
                path: path.to_path_buf(),
                mime,
                stamp: Some(stamp),
            },
        );
        Ok((url(&id), mime))
    }

    #[cfg(feature = "stage1")]
    pub(crate) fn purge_cached_prefix(&self, dir: &Path) {
        if let Ok(mut registry) = self.registry.lock() {
            let stale: Vec<(PathBuf, String)> = registry
                .indexed
                .iter()
                .filter(|(p, _)| p.starts_with(dir))
                .map(|(p, id)| (p.clone(), id.clone()))
                .collect();
            for (path, id) in stale {
                registry.indexed.remove(&path);
                registry.sources.remove(&id);
            }
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Selection {
    id: String,
    name: String,
    size: u64,
    last_modified: u64,
    #[serde(rename = "type")]
    mime: &'static str,
}

fn describe(path: PathBuf) -> Result<(Selection, Source), String> {
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let mime = media_type(&path).ok_or_else(|| format!("暂不支持该格式：{name}"))?;
    let meta = path.metadata().map_err(|_| format!("无法读取：{name}"))?;
    if !meta.is_file() {
        return Err(format!("请选择媒体文件：{name}"));
    }
    let last_modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64);
    let selection = Selection {
        id: Uuid::new_v4().to_string(),
        name,
        size: meta.len(),
        last_modified,
        mime,
    };
    Ok((
        selection,
        Source {
            path,
            mime,
            #[cfg(feature = "stage1")]
            stamp: None,
        },
    ))
}

#[tauri::command]
async fn p03_open_files(
    window: WebviewWindow,
    library: State<'_, Library>,
) -> Result<Vec<Selection>, String> {
    let items = tauri::async_runtime::spawn_blocking(move || {
        let extensions: Vec<_> = FORMATS.iter().map(|(ext, _)| *ext).collect();
        rfd::FileDialog::new()
            .set_parent(&window)
            .set_title("RhinE · 选择媒体")
            .add_filter("照片、视频与音乐", &extensions)
            .pick_files()
            .unwrap_or_default()
            .into_iter()
            .map(describe)
            .collect::<Result<Vec<_>, _>>()
    })
    .await
    .map_err(|_| "无法打开媒体选择窗口")??;
    let mut registry = library.registry.lock().map_err(|_| "媒体目录不可用")?;
    Ok(items
        .into_iter()
        .map(|(item, source)| {
            registry.sources.insert(item.id.clone(), source);
            item
        })
        .collect())
}

#[tauri::command]
fn p03_release_files(ids: Vec<String>, library: State<'_, Library>) -> Result<(), String> {
    let mut registry = library.registry.lock().map_err(|_| "媒体目录不可用")?;
    for id in ids {
        // Indexed grants have independent lifetimes from P03 picker selections.
        if Uuid::parse_str(&id).is_ok() {
            registry.sources.remove(&id);
        }
    }
    Ok(())
}

// WebView2 requests one range at a time. The result is (offset, count).
fn byte_range(header: &str, len: u64) -> Option<(u64, u64)> {
    fn number(s: &str) -> Option<u64> {
        if !s.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        s.parse().ok()
    }
    let (unit, value) = header.trim().split_once('=')?;
    if len == 0 || !unit.eq_ignore_ascii_case("bytes") {
        return None;
    }
    let (first, last) = value.split_once('-')?;
    if first.is_empty() {
        let count = number(last)?.min(len);
        return (count > 0).then_some((len - count, count.min(CHUNK)));
    }
    let start = number(first)?;
    let end = if last.is_empty() {
        len - 1
    } else {
        number(last)?.min(len - 1)
    };
    if start > end {
        return None;
    }
    Some((start, (end - start + 1).min(CHUNK)))
}

fn empty(status: StatusCode) -> Response<Vec<u8>> {
    Response::builder().status(status).body(Vec::new()).unwrap()
}

fn read_response(request: &Request<Vec<u8>>, source: Source) -> io::Result<Response<Vec<u8>>> {
    let mut file = File::open(source.path)?;
    #[cfg(feature = "stage1")]
    if let Some(expected) = source.stamp {
        // Compare the handle we are about to read, even on each range request.
        if FileStamp::read(&file)? != expected {
            return Err(io::ErrorKind::NotFound.into());
        }
    }
    let len = file.metadata()?.len();
    let mut response = Response::builder()
        .header(CONTENT_TYPE, source.mime)
        .header(ACCEPT_RANGES, "bytes");
    if request.method() == Method::HEAD {
        return Ok(response
            .header(CONTENT_LENGTH, len)
            .body(Vec::new())
            .unwrap());
    }
    let count = if let Some(range) = request.headers().get(RANGE) {
        let Some((offset, count)) = range.to_str().ok().and_then(|s| byte_range(s, len)) else {
            return Ok(response
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(CONTENT_RANGE, format!("bytes */{len}"))
                .body(Vec::new())
                .unwrap());
        };
        file.seek(SeekFrom::Start(offset))?;
        let end = offset + count - 1;
        response = response
            .status(StatusCode::PARTIAL_CONTENT)
            .header(CONTENT_RANGE, format!("bytes {offset}-{end}/{len}"));
        count
    } else {
        let limit = if source.mime.starts_with("image/") {
            MAX_IMAGE
        } else {
            CHUNK
        };
        if len > limit {
            return Ok(empty(StatusCode::PAYLOAD_TOO_LARGE));
        }
        len
    };
    let mut data = vec![0; count as usize];
    file.read_exact(&mut data)?;
    Ok(response.header(CONTENT_LENGTH, count).body(data).unwrap())
}

pub(crate) fn camera_preview(mime: &str) -> bool {
    mime.starts_with("image/x-") || matches!(mime, "image/tiff" | "image/heic")
}

fn read_thumb_response(
    request: &Request<Vec<u8>>,
    library: &Library,
    source: &Source,
    tier: u32,
) -> Option<Response<Vec<u8>>> {
    let thumb_kind = if camera_preview(source.mime) {
        thumbs::MediaThumbKind::Camera
    } else if source.mime.starts_with("image/") {
        thumbs::MediaThumbKind::Image
    } else if source.mime.starts_with("video/") {
        thumbs::MediaThumbKind::Video
    } else {
        return Some(empty(StatusCode::NOT_FOUND));
    };
    #[cfg(feature = "stage1")]
    let thumb_stamp = if let Some(expected) = &source.stamp {
        let Ok(file) = File::open(&source.path) else {
            return Some(empty(StatusCode::NOT_FOUND));
        };
        let Ok(actual) = FileStamp::read(&file) else {
            return Some(empty(StatusCode::NOT_FOUND));
        };
        if &actual != expected {
            return Some(empty(StatusCode::NOT_FOUND));
        }
        Some(thumbs::ThumbStamp {
            volume: expected.volume,
            index: expected.index,
            size: expected.size,
            modified: expected.modified,
        })
    } else {
        None
    };
    #[cfg(not(feature = "stage1"))]
    let thumb_stamp = None;

    if request.method() == Method::HEAD {
        return Some(
            Response::builder()
                .status(StatusCode::OK)
                .header(CONTENT_TYPE, "image/jpeg")
                .body(Vec::new())
                .unwrap(),
        );
    }

    let cache_dir = library.effective_thumb_dir();
    match thumbs::get_or_generate_jpeg(
        &library.thumb_pipeline,
        &cache_dir,
        &source.path,
        thumb_stamp,
        tier,
        thumb_kind,
    ) {
        Ok(bytes) => Some(
            Response::builder()
                .status(StatusCode::OK)
                .header(CONTENT_TYPE, "image/jpeg")
                .header(CONTENT_LENGTH, bytes.len())
                .body(bytes)
                .unwrap(),
        ),
        // Never serve a raw video stream to a thumbnail <img> request.
        Err(_) if thumb_kind == thumbs::MediaThumbKind::Video => Some(empty(StatusCode::NOT_FOUND)),
        // A camera file isn't a usable <img> fallback. Decoder errors must
        // never turn a wall of thumbnails into parallel full RAW downloads.
        Err(_) if thumb_kind == thumbs::MediaThumbKind::Camera => {
            Some(empty(StatusCode::UNSUPPORTED_MEDIA_TYPE))
        }
        Err(e) if e.kind() == io::ErrorKind::InvalidData
            || std::fs::metadata(&source.path).map_or(true, |m| m.len() > MAX_THUMB_FALLBACK) =>
        {
            Some(empty(StatusCode::PAYLOAD_TOO_LARGE))
        }
        // WebView may have its own decoder for small images unsupported by WIC.
        Err(_) => None,
    }
}

pub(crate) fn serve(request: &Request<Vec<u8>>, library: &Library) -> Response<Vec<u8>> {
    if request.method() == Method::OPTIONS {
        return empty(StatusCode::NO_CONTENT);
    }
    if !matches!(*request.method(), Method::GET | Method::HEAD) {
        return empty(StatusCode::METHOD_NOT_ALLOWED);
    }
    let path = request.uri().path().strip_prefix('/').unwrap_or_default();
    if let Some(id) = path.strip_prefix("thumb/") {
        #[cfg(feature = "stage1")]
        let source = library.thumbnail_source(id);
        #[cfg(not(feature = "stage1"))]
        let source = library
            .registry
            .lock()
            .ok()
            .and_then(|files| files.sources.get(id).cloned());
        return match source {
            None => empty(StatusCode::NOT_FOUND),
            Some(source) => {
                let tier = thumbs::normalize_width_tier(request.uri().query());
                if let Some(resp) = read_thumb_response(request, library, &source, tier) {
                    resp
                } else if id.starts_with("cover-") {
                    // A list grant never authorizes the underlying original.
                    empty(StatusCode::UNSUPPORTED_MEDIA_TYPE)
                } else {
                    read_response(request, source).unwrap_or_else(|err| {
                        empty(match err.kind() {
                            io::ErrorKind::NotFound => StatusCode::NOT_FOUND,
                            io::ErrorKind::PermissionDenied => StatusCode::FORBIDDEN,
                            _ => StatusCode::INTERNAL_SERVER_ERROR,
                        })
                    })
                }
            }
        };
    }
    let source = library
        .registry
        .lock()
        .ok()
        .and_then(|files| files.sources.get(path).cloned());
    match source {
        None => empty(StatusCode::NOT_FOUND),
        // A separate URL keeps original-byte exports and range EXIF reads intact.
        Some(source) if camera_preview(source.mime) && request.uri().query() == Some("view=photo")
            && !request.headers().contains_key(RANGE) =>
        {
            read_thumb_response(request, library, &source, CAMERA_PREVIEW_PX)
                .unwrap_or_else(|| empty(StatusCode::UNSUPPORTED_MEDIA_TYPE))
        }
        Some(source) => read_response(request, source).unwrap_or_else(|err| {
            empty(match err.kind() {
                io::ErrorKind::NotFound => StatusCode::NOT_FOUND,
                io::ErrorKind::PermissionDenied => StatusCode::FORBIDDEN,
                _ => StatusCode::INTERNAL_SERVER_ERROR,
            })
        }),
    }
}

fn decode_percent_utf8(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let h1 = (bytes[i + 1] as char).to_digit(16);
            let h2 = (bytes[i + 2] as char).to_digit(16);
            if let (Some(a), Some(b)) = (h1, h2) {
                out.push(((a << 4) | b) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn normalize_export_ext(raw: Option<&str>) -> (&'static str, &'static str) {
    match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("jpg" | "jpeg") => ("jpg", "JPEG Image"),
        Some("webp") => ("webp", "WebP Image"),
        _ => ("png", "PNG Image"),
    }
}

fn is_windows_reserved_name(stem: &str) -> bool {
    let upper = stem.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn has_matching_export_magic(bytes: &[u8], ext: &str) -> bool {
    match ext {
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpg" => bytes.starts_with(&[0xFF, 0xD8, 0xFF]),
        "webp" => bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        _ => false,
    }
}

fn sanitize_export_filename(raw: &str, ext: &str) -> String {
    let decoded = decode_percent_utf8(raw);
    let leaf = decoded
        .rsplit(['/', '\\'])
        .find(|s| !s.is_empty())
        .unwrap_or("");
    let cleaned: String = leaf
        .chars()
        .map(|ch| {
            if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
                || (ch as u32) < 0x20
            {
                '_'
            } else {
                ch
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    let lower = trimmed.to_ascii_lowercase();
    let without_ext = [".png", ".jpg", ".jpeg", ".webp"]
        .iter()
        .find_map(|suffix| {
            if lower.ends_with(suffix) {
                Some(&trimmed[..trimmed.len() - suffix.len()])
            } else {
                None
            }
        })
        .unwrap_or(trimmed);
    let stem: String = without_ext
        .trim_end_matches(['.', ' '])
        .chars()
        .take(120)
        .collect();
    let final_stem = if stem.is_empty() {
        "aare-export".to_owned()
    } else if is_windows_reserved_name(&stem) {
        format!("_{stem}")
    } else {
        stem
    };
    format!("{final_stem}.{ext}")
}

#[tauri::command]
async fn p03_save_export_image(
    window: WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<String>, String> {
    let tauri::ipc::InvokeBody::Raw(raw_bytes) = request.body() else {
        return Err("无效导出图像数据".into());
    };
    if raw_bytes.is_empty() {
        return Err("导出图像为空".into());
    }
    if raw_bytes.len() > MAX_EXPORT_BYTES {
        return Err("导出图像超过大小限制".into());
    }
    let (ext, filter_label) = normalize_export_ext(
        request
            .headers()
            .get("x-export-ext")
            .and_then(|v| v.to_str().ok()),
    );
    if !has_matching_export_magic(raw_bytes, ext) {
        return Err("导出图像编码头与目标格式不匹配".into());
    }
    let bytes = raw_bytes.to_vec();
    let raw_name = request
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("aare-export");
    let suggested = sanitize_export_filename(raw_name, ext);

    tauri::async_runtime::spawn_blocking(move || {
        let Some(mut path) = rfd::FileDialog::new()
            .set_parent(&window)
            .set_title("AarE · Export Specimen")
            .set_file_name(&suggested)
            .add_filter(filter_label, &[ext])
            .save_file()
        else {
            return Ok(None);
        };
        let needs_ext = path
            .extension()
            .and_then(|e| e.to_str())
            .is_none_or(|e| {
                let low = e.to_ascii_lowercase();
                !matches!(
                    (ext, low.as_str()),
                    ("png", "png") | ("jpg", "jpg" | "jpeg") | ("webp", "webp")
                )
            });
        if needs_ext {
            path.set_extension(ext);
        }
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| std::path::Path::new("."));
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("aare-export");
        let tmp = parent.join(format!("{stem}.{}.tmp", Uuid::new_v4()));
        std::fs::write(&tmp, &bytes).map_err(|e| format!("写入导出临时文件失败: {e}"))?;
        if let Err(e) = std::fs::rename(&tmp, &path) {
            let _ = std::fs::remove_file(&tmp);
            return Err(format!("保存导出文件失败: {e}"));
        }
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|_| "导出保存任务中断".to_owned())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BatchExportDir {
    token: String,
    dir_path: String,
}

fn resolve_unique_export_path(dir: &Path, suggested_name: &str, ext: &str) -> Result<PathBuf, String> {
    let candidate = dir.join(suggested_name);
    if !candidate.exists() {
        return Ok(candidate);
    }
    let stem = Path::new(suggested_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("aare-export");
    for n in 2..=999u32 {
        let next = dir.join(format!("{stem}_{n:02}.{ext}"));
        if !next.exists() {
            return Ok(next);
        }
    }
    Err("目标目录同类导出文件过多，请更换导出目录".into())
}

#[tauri::command]
async fn p03_pick_export_dir(
    window: WebviewWindow,
    library: State<'_, Library>,
) -> Result<Option<BatchExportDir>, String> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_parent(&window)
            .set_title("AarE · Select Batch Export Directory")
            .pick_folder()
    })
    .await
    .map_err(|_| "打开目录选择窗口失败")?;

    let Some(dir) = picked else {
        return Ok(None);
    };
    if !dir.is_dir() {
        return Err("所选导出目标不是有效目录".into());
    }
    let dir_path = dir.to_string_lossy().into_owned();
    let token = Uuid::new_v4().to_string();
    let mut dirs = library
        .batch_export_dirs
        .lock()
        .map_err(|_| "批量导出目录授权不可用")?;
    if dirs.len() >= 16 {
        dirs.clear();
    }
    dirs.insert(token.clone(), dir);
    Ok(Some(BatchExportDir { token, dir_path }))
}

#[tauri::command]
async fn p03_save_batch_export_file(
    library: State<'_, Library>,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(raw_bytes) = request.body() else {
        return Err("无效导出图像数据".into());
    };
    if raw_bytes.is_empty() {
        return Err("导出图像为空".into());
    }
    if raw_bytes.len() > MAX_EXPORT_BYTES {
        return Err("导出图像超过大小限制".into());
    }
    let token = request
        .headers()
        .get("x-export-token")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("缺少批量导出目录授权令牌")?
        .to_owned();
    let dir = library
        .batch_export_dirs
        .lock()
        .map_err(|_| "批量导出目录授权不可用")?
        .get(&token)
        .cloned()
        .ok_or("批量导出目录未授权或已失效，请重新选择目录")?;
    if !dir.is_dir() {
        return Err("批量导出目标目录不可用".into());
    }
    let (ext, _) = normalize_export_ext(
        request
            .headers()
            .get("x-export-ext")
            .and_then(|v| v.to_str().ok()),
    );
    if !has_matching_export_magic(raw_bytes, ext) {
        return Err("导出图像编码头与目标格式不匹配".into());
    }
    let bytes = raw_bytes.to_vec();
    let raw_name = request
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("aare-export");
    let suggested = sanitize_export_filename(raw_name, ext);

    tauri::async_runtime::spawn_blocking(move || {
        let dest = resolve_unique_export_path(&dir, &suggested, ext)?;
        let stem = dest
            .file_stem()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("aare-export");
        let tmp = dir.join(format!("{stem}.{}.tmp", Uuid::new_v4()));
        std::fs::write(&tmp, &bytes).map_err(|e| format!("写入批量导出临时文件失败: {e}"))?;
        if let Err(e) = std::fs::rename(&tmp, &dest) {
            let _ = std::fs::remove_file(&tmp);
            return Err(format!("保存批量导出文件失败: {e}"));
        }
        Ok(dest
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned())
    })
    .await
    .map_err(|_| "批量导出任务中断".to_owned())?
}

pub fn handler() -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool {
    tauri::generate_handler![
        p03_open_files,
        p03_release_files,
        p03_save_export_image,
        p03_pick_export_dir,
        p03_save_batch_export_file
    ]
}

fn is_allowed_cors_origin(origin: &[u8]) -> bool {
    if matches!(
        origin,
        b"https://tauri.localhost" | b"http://tauri.localhost" | b"tauri://localhost"
    ) {
        return true;
    }
    #[cfg(debug_assertions)]
    if matches!(
        origin,
        b"http://127.0.0.1:43103" | b"http://127.0.0.1:43100"
    ) {
        return true;
    }
    false
}

pub fn install(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder
        .manage(Library::default())
        .register_asynchronous_uri_scheme_protocol("rhine-media", |context, request, responder| {
            let app = context.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                let raw_path = request.uri().path().strip_prefix('/').unwrap_or_default();
                let is_thumb = raw_path.starts_with("thumb/lib-") || raw_path.starts_with("thumb/cover-");
                let is_camera_view = request.uri().query() == Some("view=photo");
                let is_indexed_grant = raw_path.starts_with("lib-") || is_thumb;
                let media_lib = app.state::<Library>();
                media_lib.ensure_thumb_dir(&app);
                let mut response = serve(&request, &media_lib);
                let ok_status = response.status().is_success();
                let headers = response.headers_mut();
                if is_camera_view {
                    headers.insert(VARY, HeaderValue::from_static("Range"));
                }
                headers.insert(
                    CACHE_CONTROL,
                    HeaderValue::from_static(if !ok_status {
                        "no-store"
                    } else if is_thumb {
                        "private, max-age=86400"
                    } else if is_indexed_grant {
                        "private, max-age=3600"
                    } else {
                        "no-store"
                    }),
                );
                if let Some(origin) = request.headers().get(ORIGIN) {
                    if is_allowed_cors_origin(origin.as_bytes()) {
                        headers.insert(ACCESS_CONTROL_ALLOW_ORIGIN, origin.clone());
                    }
                }
                headers.insert(
                    ACCESS_CONTROL_ALLOW_METHODS,
                    HeaderValue::from_static("GET, HEAD, OPTIONS"),
                );
                headers.insert(
                    ACCESS_CONTROL_ALLOW_HEADERS,
                    HeaderValue::from_static("Range"),
                );
                headers.insert(
                    ACCESS_CONTROL_EXPOSE_HEADERS,
                    HeaderValue::from_static("Content-Range, Accept-Ranges"),
                );
                responder.respond(response);
            });
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(feature = "stage1")]
    #[test]
    fn indexed_urls_are_opaque_reusable_and_bound_to_the_open_file() {
        let library = Library::default();
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        std::fs::create_dir(&root).unwrap();
        let relative = Path::new("photo #1.jpg");
        let path = root.join(relative);
        std::fs::write(&path, b"original").unwrap();
        let issue = || {
            library
                .clone()
                .authorize_file(&root, relative, &File::open(&path).unwrap())
                .unwrap()
        };
        let (url, mime) = issue();
        assert_eq!(mime, "image/jpeg");
        assert!(!url.contains("photo"));
        assert_eq!(issue().0, url);
        let req = Request::get(&url)
            .header(RANGE, "bytes=1-3")
            .body(vec![])
            .unwrap();
        assert_eq!(serve(&req, &library).body(), b"rig");
        assert_eq!(serve(&req, &Library::default()).status(), 404);

        // Reusing an indexed path for a different file must never give the
        // original grant access to the replacement, even at identical size.
        let moved = root.join("other.jpg");
        std::fs::rename(&path, &moved).unwrap();
        std::fs::write(&path, b"new data").unwrap();
        assert_eq!(serve(&req, &library).status(), 404);
        let replacement = issue().0;
        assert_ne!(replacement, url);
        assert_eq!(library.registry.lock().unwrap().sources.len(), 1);
        let req_new = Request::get(replacement).body(vec![]).unwrap();
        assert_eq!(serve(&req_new, &library).body(), b"new data");
        std::fs::remove_file(path).unwrap();
        std::fs::remove_file(moved).unwrap();
        std::fs::remove_dir(root).unwrap();
    }

    #[cfg(feature = "stage1")]
    #[test]
    fn indexed_paths_reject_escape_and_non_files() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let icon = root.join("icons/icon.png");
        assert_eq!(
            checked_path(&root, Path::new("icons/icon.png")).unwrap(),
            icon
        );
        for relative in [
            Path::new(""),
            Path::new("icons"),
            &icon,
            Path::new("icons/../icons/icon.png"),
        ] {
            assert!(checked_path(&root, relative).is_err());
        }
        #[cfg(windows)]
        assert!(checked_path(&root, Path::new("icons/icon.png:stream")).is_err());
    }

    #[test]
    fn offsets_are_exact_and_reads_are_capped() {
        assert_eq!(byte_range("bytes=0-0", 10), Some((0, 1)));
        assert_eq!(byte_range("bytes=6-30", 10), Some((6, 4)));
        assert_eq!(byte_range("bytes=-4", 10), Some((6, 4)));
        assert_eq!(byte_range("bytes=-40", 10), Some((0, 10)));
        assert_eq!(byte_range("bytes=6-", 10), Some((6, 4)));
        assert_eq!(
            byte_range("bytes=4294967296-", 1 << 34),
            Some((1 << 32, CHUNK))
        );
        assert_eq!(byte_range("bytes=4-9000000", 1 << 34), Some((4, CHUNK)));
    }

    #[test]
    fn invalid_ranges_never_return_a_full_body() {
        for value in [
            "bytes=10-",
            "bytes=1-0",
            "bytes=-0",
            "bytes=-",
            "bytes=1-2,4-5",
            "bytes=+1-2",
            "seconds=0-2",
            "bytes=18446744073709551616-",
        ] {
            assert_eq!(byte_range(value, 10), None, "{value}");
        }
        assert_eq!(byte_range("bytes=0-", 0), None);
    }

    #[test]
    fn selected_image_is_read_by_id_and_not_by_path() {
        let library = Library::default();
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("icons/icon.png");
        let (selection, source) = describe(path.clone()).unwrap();
        let payload = serde_json::to_value(&selection).unwrap();
        assert_eq!(payload["type"], "image/png");
        assert_eq!(payload["name"], "icon.png");
        assert!(payload["lastModified"].is_number());
        assert_eq!(payload.as_object().unwrap().len(), 5);
        let url = format!("rhine-media://localhost/{}", selection.id);
        let req = Request::get(&url).body(vec![]).unwrap();
        assert_eq!(serve(&req, &library).status(), 404);
        library
            .registry
            .lock()
            .unwrap()
            .sources
            .insert(selection.id.clone(), source);
        let res = serve(&req, &library);
        assert_eq!(res.status(), 200);
        assert_eq!(res.body(), &std::fs::read(path).unwrap());
        let req_by_name = Request::get("/icon.png").body(vec![]).unwrap();
        assert_eq!(serve(&req_by_name, &library).status(), 404);
        library.registry.lock().unwrap().sources.remove(&selection.id);
        assert_eq!(serve(&req, &library).status(), 404);
    }

    #[test]
    fn native_video_supports_head_seek_and_unsatisfiable_ranges() {
        use std::io::Write;
        let path = std::env::temp_dir().join(format!("{}.MP4", Uuid::new_v4()));
        let mut temp = File::create_new(&path).unwrap();
        temp.seek(SeekFrom::Start(CHUNK)).unwrap();
        temp.write_all(b"abcd").unwrap();
        drop(temp);
        let (selection, source) = describe(path.clone()).unwrap();
        let request = |method: Method, range: Option<&str>| {
            let mut r = Request::builder().method(method);
            if let Some(value) = range {
                r = r.header(RANGE, value);
            }
            read_response(&r.body(Vec::new()).unwrap(), source.clone()).unwrap()
        };
        let head = request(Method::HEAD, None);
        let whole = request(Method::GET, None);
        let first = request(Method::GET, Some("bytes=0-"));
        let tail = request(Method::GET, Some("bytes=-3"));
        let bad = request(Method::GET, Some("bytes=9000000-"));
        std::fs::remove_file(path).unwrap();
        assert_eq!(head.status(), 200);
        assert!(head.body().is_empty());
        assert_eq!(head.headers()[CONTENT_TYPE], "video/mp4");
        assert_eq!(head.headers()[CONTENT_LENGTH], selection.size.to_string());
        assert_eq!(whole.status(), 413);
        assert_eq!(first.status(), 206);
        assert_eq!(first.body().len() as u64, CHUNK);
        assert_eq!(first.headers()[ACCEPT_RANGES], "bytes");
        assert_eq!(tail.status(), 206);
        assert_eq!(tail.body(), b"bcd");
        assert_eq!(tail.headers()[CONTENT_LENGTH], "3");
        assert_eq!(
            tail.headers()[CONTENT_RANGE],
            format!("bytes {}-{}/{}", CHUNK + 1, CHUNK + 3, CHUNK + 4)
        );
        assert_eq!(bad.status(), 416);
        assert_eq!(
            bad.headers()[CONTENT_RANGE],
            format!("bytes */{}", CHUNK + 4)
        );
        assert!(bad.body().is_empty());
    }

    #[test]
    fn video_thumbnail_endpoint_never_leaks_raw_video_bytes_on_invalid_file() {
        let library = Library::default();
        let path = std::env::temp_dir().join(format!("{}.mp4", Uuid::new_v4()));
        std::fs::write(&path, b"not_a_valid_mp4_stream").unwrap();
        let (selection, source) = describe(path.clone()).unwrap();
        library
            .registry
            .lock()
            .unwrap()
            .sources
            .insert(selection.id.clone(), source);
        let req = Request::get(format!("http://rhine-media.localhost/thumb/{}?w=360", selection.id))
            .body(vec![])
            .unwrap();
        let res = serve(&req, &library);
        let _ = std::fs::remove_file(path);
        assert_eq!(res.status(), 404);
        assert!(res.body().is_empty());
    }

    #[cfg(feature = "stage1")]
    #[test]
    fn camera_preview_and_thumbnail_failure_never_return_raw_payloads() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap()
            .join(".local").join(format!("native-raw-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let library = Library::default();
        library.thumb_dir.set(root.join("thumbs")).unwrap();
        let raw = Path::new("sensor.nef");
        let path = root.join(raw);
        std::fs::write(&path, b"invalid camera original").unwrap();
        let (url, mime) = library.authorize_file(&root, raw, &File::open(&path).unwrap()).unwrap();
        assert!(camera_preview(mime));
        let preview = format!("{url}?view=photo");
        for view in [&preview, &thumb_url(&url, 360)] {
            let res = serve(&Request::get(view).body(vec![]).unwrap(), &library);
            assert_eq!(res.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
            assert!(res.body().is_empty());
        }
        for original in [&url, &preview] {
            let req = Request::get(original).header(RANGE, "bytes=8-13").body(vec![]).unwrap();
            let res = serve(&req, &library);
            assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
            assert_eq!(res.body(), b"camera");
        }
        let original = serve(&Request::get(&url).body(vec![]).unwrap(), &library);
        assert_eq!(original.body(), b"invalid camera original");
        assert_eq!(std::fs::read(path).unwrap(), *original.body());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(all(windows, feature = "stage1"))]
    #[test]
    fn wic_camera_view_encodes_jpeg_and_preserves_tiff_original() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap()
            .join(".local").join(format!("native-tiff-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let library = Library::default();
        library.thumb_dir.set(root.join("thumbs")).unwrap();
        let relative = Path::new("sample.tiff");
        let path = root.join(relative);
        // Minimal uncompressed 8-bit greyscale TIFF, one strip with 4 pixels.
        let mut bytes = b"II*\0\x08\0\0\0\x09\0".to_vec();
        for (tag, kind, value) in [
            (256u16, 4u16, 2u32), (257, 4, 2), (258, 3, 8), (259, 3, 1),
            (262, 3, 1), (273, 4, 122), (277, 3, 1), (278, 4, 2), (279, 4, 4),
        ] {
            bytes.extend(tag.to_le_bytes());
            bytes.extend(kind.to_le_bytes());
            bytes.extend(1u32.to_le_bytes());
            bytes.extend(value.to_le_bytes());
        }
        bytes.extend([0, 0, 0, 0, 0, 85, 170, 255]);
        std::fs::write(&path, &bytes).unwrap();
        let (url, _) = library.authorize_file(&root, relative, &File::open(&path).unwrap()).unwrap();
        let req = Request::get(format!("{url}?view=photo")).body(vec![]).unwrap();
        let jpeg = serve(&req, &library);
        assert_eq!(jpeg.status(), 200);
        assert_eq!(jpeg.headers()[CONTENT_TYPE], "image/jpeg");
        assert!(jpeg.body().starts_with(&[0xff, 0xd8]));
        assert_eq!(std::fs::read(path).unwrap(), bytes);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn export_ext_normalizes_allowlisted_formats() {
        assert_eq!(normalize_export_ext(Some("jpg")), ("jpg", "JPEG Image"));
        assert_eq!(normalize_export_ext(Some("JPEG")), ("jpg", "JPEG Image"));
        assert_eq!(normalize_export_ext(Some("webp")), ("webp", "WebP Image"));
        assert_eq!(normalize_export_ext(Some("png")), ("png", "PNG Image"));
        assert_eq!(normalize_export_ext(Some("exe")), ("png", "PNG Image"));
        assert_eq!(normalize_export_ext(None), ("png", "PNG Image"));
    }

    #[test]
    fn export_filename_sanitizes_percent_encoded_cjk_and_forbidden_chars() {
        assert_eq!(
            sanitize_export_filename("dir/%E7%BB%88%E6%9C%AB%E5%9C%B0%3A01.png", "jpg"),
            "终末地_01.jpg"
        );
        assert_eq!(
            sanitize_export_filename("bad<>:\"|?*.webp", "webp"),
            "bad_______.webp"
        );
        assert_eq!(sanitize_export_filename("...", "png"), "aare-export.png");
        assert_eq!(sanitize_export_filename("CON.png", "png"), "_CON.png");
        assert_eq!(sanitize_export_filename("com1.jpg", "jpg"), "_com1.jpg");
        assert_eq!(sanitize_export_filename("nul", "webp"), "_nul.webp");

        assert!(has_matching_export_magic(b"\x89PNG\r\n\x1a\nxxxx", "png"));
        assert!(!has_matching_export_magic(b"RIFF1234WEBP", "png"));
        assert!(has_matching_export_magic(b"\xFF\xD8\xFF\xE0", "jpg"));
        assert!(has_matching_export_magic(b"RIFF1234WEBPxxxx", "webp"));
    }

    #[test]
    fn batch_export_path_deduplicates_without_overwriting() {
        let dir = std::env::temp_dir().join(format!("aare-batch-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let first = resolve_unique_export_path(&dir, "frame_plate.png", "png").unwrap();
        assert_eq!(first, dir.join("frame_plate.png"));
        std::fs::write(&first, b"existing").unwrap();

        let second = resolve_unique_export_path(&dir, "frame_plate.png", "png").unwrap();
        assert_eq!(second, dir.join("frame_plate_02.png"));
        std::fs::write(&second, b"second").unwrap();

        let third = resolve_unique_export_path(&dir, "frame_plate.png", "png").unwrap();
        assert_eq!(third, dir.join("frame_plate_03.png"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
