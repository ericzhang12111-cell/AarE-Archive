use std::{
    collections::{HashMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

pub(crate) const THUMB_SMALL_PX: u32 = 360;
pub(crate) const THUMB_COVER_PX: u32 = 960;
pub(crate) const THUMB_PREVIEW_PX: u32 = 1600;
const MAX_CONCURRENT_DECODES: usize = 4;
const MAX_SOURCE_PIXELS: u64 = 160_000_000;
const MAX_CACHED_JPEG: u64 = 32 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum MediaThumbKind {
    Image,
    Camera,
    Video,
}

#[derive(Clone, Copy)]
pub(super) struct ThumbStamp {
    pub volume: u64,
    pub index: u64,
    pub size: u64,
    pub modified: SystemTime,
}

pub(crate) fn normalize_width_tier(query: Option<&str>) -> u32 {
    let Some(q) = query else {
        return THUMB_SMALL_PX;
    };
    for pair in q.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == "w" {
                if let Ok(width) = v.parse::<u32>() {
                    return if width <= 480 {
                        THUMB_SMALL_PX
                    } else if width <= 1120 {
                        THUMB_COVER_PX
                    } else {
                        THUMB_PREVIEW_PX
                    };
                }
            }
        }
    }
    THUMB_SMALL_PX
}

struct Semaphore {
    active: Mutex<usize>,
    cv: Condvar,
    max: usize,
}

impl Semaphore {
    fn new(max: usize) -> Self {
        Self {
            active: Mutex::new(0),
            cv: Condvar::new(),
            max: max.max(1),
        }
    }

    fn acquire(&self) -> SemaphoreGuard<'_> {
        let mut count = self.active.lock().unwrap_or_else(|e| e.into_inner());
        while *count >= self.max {
            count = self.cv.wait(count).unwrap_or_else(|e| e.into_inner());
        }
        *count += 1;
        SemaphoreGuard(self)
    }
}

struct SemaphoreGuard<'a>(&'a Semaphore);

impl Drop for SemaphoreGuard<'_> {
    fn drop(&mut self) {
        let mut count = self.0.active.lock().unwrap_or_else(|e| e.into_inner());
        *count = count.saturating_sub(1);
        self.0.cv.notify_one();
    }
}

type FlightWaiter = Arc<(Mutex<Option<Result<(), String>>>, Condvar)>;

pub(crate) struct ThumbPipeline {
    slots: Semaphore,
    camera_slot: Semaphore,
    inflight: Mutex<HashMap<String, FlightWaiter>>,
}

impl Default for ThumbPipeline {
    fn default() -> Self {
        Self {
            slots: Semaphore::new(MAX_CONCURRENT_DECODES),
            camera_slot: Semaphore::new(1),
            inflight: Mutex::new(HashMap::new()),
        }
    }
}

struct FlightGuard<'a> {
    map: &'a Mutex<HashMap<String, FlightWaiter>>,
    key: String,
    waiter: FlightWaiter,
    settled: bool,
}

impl<'a> FlightGuard<'a> {
    fn finish(&mut self, res: Result<(), String>) {
        if self.settled {
            return;
        }
        self.settled = true;
        {
            let mut map = self.map.lock().unwrap_or_else(|e| e.into_inner());
            map.remove(&self.key);
        }
        let (done, cv) = &*self.waiter;
        let mut slot = done.lock().unwrap_or_else(|e| e.into_inner());
        *slot = Some(res);
        cv.notify_all();
    }
}

impl Drop for FlightGuard<'_> {
    fn drop(&mut self) {
        if !self.settled {
            self.finish(Err("thumbnail leader aborted".into()));
        }
    }
}

enum FlightRole<'a> {
    Leader(FlightGuard<'a>),
    Follower(FlightWaiter),
}

impl ThumbPipeline {
    fn join_or_lead(&self, key: &str) -> FlightRole<'_> {
        let mut map = self.inflight.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = map.get(key) {
            return FlightRole::Follower(Arc::clone(existing));
        }
        let waiter: FlightWaiter = Arc::new((Mutex::new(None), Condvar::new()));
        map.insert(key.to_owned(), Arc::clone(&waiter));
        FlightRole::Leader(FlightGuard {
            map: &self.inflight,
            key: key.to_owned(),
            waiter,
            settled: false,
        })
    }
}

fn ensure_cache_dir_once(cache_dir: &Path) -> io::Result<()> {
    static CREATED_DIRS: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    let set = CREATED_DIRS.get_or_init(|| Mutex::new(HashSet::new()));
    if let Ok(guard) = set.lock() {
        if guard.contains(cache_dir) {
            return Ok(());
        }
    }
    fs::create_dir_all(cache_dir)?;
    if let Ok(mut guard) = set.lock() {
        if guard.len() > 64 {
            guard.clear();
        }
        guard.insert(cache_dir.to_path_buf());
    }
    Ok(())
}

fn modified_nanos(modified: SystemTime) -> u128 {
    modified
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

pub(super) fn cache_key(
    source_path: &Path,
    stamp: Option<ThumbStamp>,
    max_edge: u32,
) -> io::Result<String> {
    let mut hasher = blake3::Hasher::new();
    if let Some(s) = stamp {
        hasher.update(b"stamp:");
        hasher.update(&s.volume.to_le_bytes());
        hasher.update(&s.index.to_le_bytes());
        hasher.update(&s.size.to_le_bytes());
        hasher.update(&modified_nanos(s.modified).to_le_bytes());
    } else {
        let meta = fs::metadata(source_path)?;
        let modified = meta.modified().unwrap_or(UNIX_EPOCH);
        let path_str = source_path.to_string_lossy();
        hasher.update(b"path:");
        hasher.update(path_str.as_bytes());
        hasher.update(&meta.len().to_le_bytes());
        hasher.update(&modified_nanos(modified).to_le_bytes());
    }
    hasher.update(&max_edge.to_le_bytes());
    let hex = hasher.finalize().to_hex();
    Ok(format!("{}_w{max_edge}.jpg", &hex[..24]))
}

fn cached_jpeg(path: &Path) -> io::Result<Vec<u8>> {
    use std::io::Read;
    let file = fs::File::open(path)?;
    let len = file.metadata()?.len();
    if len == 0 || len > MAX_CACHED_JPEG {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "invalid JPEG cache size"));
    }
    let mut bytes = Vec::with_capacity(len as usize);
    file.take(len).read_to_end(&mut bytes)?;
    if !bytes.starts_with(&[0xff, 0xd8]) || !bytes.ends_with(&[0xff, 0xd9]) {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "incomplete JPEG cache"));
    }
    Ok(bytes)
}

pub(super) fn get_or_generate_jpeg(
    pipeline: &ThumbPipeline,
    cache_dir: &Path,
    src_path: &Path,
    stamp: Option<ThumbStamp>,
    max_edge: u32,
    kind: MediaThumbKind,
) -> io::Result<Vec<u8>> {
    ensure_cache_dir_once(cache_dir)?;
    let filename = cache_key(src_path, stamp, max_edge)?;
    let final_path = cache_dir.join(&filename);

    if let Ok(bytes) = cached_jpeg(&final_path) {
        return Ok(bytes);
    }

    match pipeline.join_or_lead(&filename) {
        FlightRole::Follower(waiter) => {
            let (done, cv) = &*waiter;
            let mut finished = done.lock().unwrap_or_else(|e| e.into_inner());
            while finished.is_none() {
                finished = cv.wait(finished).unwrap_or_else(|e| e.into_inner());
            }
            if let Some(Err(msg)) = finished.as_ref() {
                return Err(io::Error::other(msg.clone()));
            }
            cached_jpeg(&final_path)
        }
        FlightRole::Leader(mut guard) => {
            let res = get_or_generate_direct(
                pipeline,
                cache_dir,
                &final_path,
                &filename,
                src_path,
                max_edge,
                kind,
            );
            guard.finish(res.as_ref().map(|_| ()).map_err(|e| e.to_string()));
            res
        }
    }
}

fn get_or_generate_direct(
    pipeline: &ThumbPipeline,
    cache_dir: &Path,
    final_path: &Path,
    filename: &str,
    src_path: &Path,
    max_edge: u32,
    kind: MediaThumbKind,
) -> io::Result<Vec<u8>> {
    // Camera codecs can allocate a full sensor frame internally. Queue them
    // separately so large files cannot occupy every ordinary thumbnail slot.
    let camera = kind == MediaThumbKind::Camera;
    let _camera_slot = camera.then(|| pipeline.camera_slot.acquire());
    let _slot = pipeline.slots.acquire();
    if let Ok(bytes) = cached_jpeg(final_path) {
        return Ok(bytes);
    }

    let tmp_path = cache_dir.join(format!("{filename}.{}.tmp", Uuid::new_v4()));
    let gen_res = match kind {
        MediaThumbKind::Image | MediaThumbKind::Camera => generate_jpeg_wic(src_path, &tmp_path, max_edge, camera),
        MediaThumbKind::Video => generate_video_jpeg_shell(src_path, &tmp_path, max_edge),
    };
    if let Err(err) = gen_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, final_path) {
        if final_path.is_file() {
            let _ = fs::remove_file(&tmp_path);
        } else {
            let _ = fs::remove_file(&tmp_path);
            return Err(err);
        }
    }

    cached_jpeg(final_path)
}

#[cfg(windows)]
struct ComScope(bool);

#[cfg(windows)]
impl Drop for ComScope {
    fn drop(&mut self) {
        if self.0 {
            unsafe { windows::Win32::System::Com::CoUninitialize() };
        }
    }
}

#[cfg(windows)]
fn init_com_mta() -> io::Result<ComScope> {
    use windows::Win32::{
        Foundation::{RPC_E_CHANGED_MODE, S_FALSE, S_OK},
        System::Com::{CoInitializeEx, COINIT_MULTITHREADED},
    };
    let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    if hr == S_OK || hr == S_FALSE {
        Ok(ComScope(true))
    } else if hr == RPC_E_CHANGED_MODE {
        Ok(ComScope(false))
    } else {
        Err(io::Error::other(format!("CoInitializeEx failed: {hr:?}")))
    }
}

#[cfg(windows)]
fn map_win_err(e: windows::core::Error) -> io::Error {
    io::Error::other(e.to_string())
}

fn validate_dimensions(width: u32, height: u32) -> io::Result<()> {
    if width == 0 || height == 0 || width.max(height) > 65_535
        || u64::from(width) * u64::from(height) > MAX_SOURCE_PIXELS
    {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "unsupported source dimensions"));
    }
    Ok(())
}

#[cfg(windows)]
unsafe fn encode_wic_source_to_jpeg(
    factory: &windows::Win32::Graphics::Imaging::IWICImagingFactory,
    source: &windows::Win32::Graphics::Imaging::IWICBitmapSource,
    dst_path: &Path,
    max_edge: u32,
) -> io::Result<()> {
    use windows::{
        core::HSTRING,
        Win32::{
            Foundation::GENERIC_WRITE,
            Graphics::Imaging::{
                GUID_ContainerFormatJpeg, GUID_WICPixelFormat24bppBGR, IWICBitmapFrameEncode,
                WICBitmapDitherTypeNone, WICBitmapEncoderNoCache, WICBitmapInterpolationModeFant,
                WICBitmapPaletteTypeCustom,
            },
            System::Com::StructuredStorage::IPropertyBag2,
        },
    };

    let (mut src_w, mut src_h) = (0u32, 0u32);
    source.GetSize(&mut src_w, &mut src_h).map_err(map_win_err)?;
    validate_dimensions(src_w, src_h)?;

    let (dst_w, dst_h) = scaled_dimensions(src_w, src_h, max_edge);

    let scaler = factory.CreateBitmapScaler().map_err(map_win_err)?;
    scaler
        .Initialize(source, dst_w, dst_h, WICBitmapInterpolationModeFant)
        .map_err(map_win_err)?;

    let converter = factory.CreateFormatConverter().map_err(map_win_err)?;
    converter
        .Initialize(
            &scaler,
            &GUID_WICPixelFormat24bppBGR,
            WICBitmapDitherTypeNone,
            None,
            0.0,
            WICBitmapPaletteTypeCustom,
        )
        .map_err(map_win_err)?;

    {
        let stream = factory.CreateStream().map_err(map_win_err)?;
        stream
            .InitializeFromFilename(&HSTRING::from(dst_path.as_os_str()), GENERIC_WRITE.0)
            .map_err(map_win_err)?;

        let encoder = factory
            .CreateEncoder(&GUID_ContainerFormatJpeg, std::ptr::null())
            .map_err(map_win_err)?;
        encoder
            .Initialize(&stream, WICBitmapEncoderNoCache)
            .map_err(map_win_err)?;

        let mut frame_encode: Option<IWICBitmapFrameEncode> = None;
        let mut props: Option<IPropertyBag2> = None;
        encoder
            .CreateNewFrame(&mut frame_encode, &mut props)
            .map_err(map_win_err)?;
        let frame_encode =
            frame_encode.ok_or_else(|| io::Error::other("missing WIC frame encode"))?;
        frame_encode
            .Initialize(props.as_ref())
            .map_err(map_win_err)?;
        frame_encode.SetSize(dst_w, dst_h).map_err(map_win_err)?;
        let mut fmt = GUID_WICPixelFormat24bppBGR;
        frame_encode
            .SetPixelFormat(&mut fmt)
            .map_err(map_win_err)?;
        frame_encode
            .WriteSource(&converter, std::ptr::null())
            .map_err(map_win_err)?;
        frame_encode.Commit().map_err(map_win_err)?;
        encoder.Commit().map_err(map_win_err)?;
    }

    Ok(())
}

#[cfg(windows)]
fn generate_jpeg_wic(src_path: &Path, dst_path: &Path, max_edge: u32, camera: bool) -> io::Result<()> {
    use windows::{
        core::HSTRING,
        Win32::{
            Foundation::GENERIC_READ,
            Graphics::Imaging::{
                CLSID_WICImagingFactory, IWICBitmapSource, IWICImagingFactory,
                WICDecodeMetadataCacheOnDemand,
            },
            System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER},
        },
    };

    unsafe {
        let _com = init_com_mta()?;
        let factory: IWICImagingFactory =
            CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)
                .map_err(map_win_err)?;
        let decoder = factory
            .CreateDecoderFromFilename(
                &HSTRING::from(src_path.as_os_str()),
                None,
                GENERIC_READ,
                WICDecodeMetadataCacheOnDemand,
            )
            .map_err(map_win_err)?;
        if camera {
            // Let the codec supply embedded previews where possible. Never
            // enlarge a contact sheet in place of the higher-resolution view.
            let fits = |source: &IWICBitmapSource| {
                let (mut w, mut h) = (0, 0);
                source.GetSize(&mut w, &mut h).is_ok() && w.max(h) >= max_edge
                    && validate_dimensions(w, h).is_ok()
            };
            if let Some(preview) = decoder.GetThumbnail().ok().filter(fits)
                .or_else(|| decoder.GetPreview().ok().filter(fits))
            {
                return encode_wic_source_to_jpeg(&factory, &preview, dst_path, max_edge);
            }
        }
        let frame: IWICBitmapSource = decoder.GetFrame(0).map_err(map_win_err)?.into();
        encode_wic_source_to_jpeg(&factory, &frame, dst_path, max_edge)
    }
}

#[cfg(windows)]
fn init_com_sta() -> io::Result<ComScope> {
    use windows::Win32::{
        Foundation::{RPC_E_CHANGED_MODE, S_FALSE, S_OK},
        System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED},
    };
    let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    if hr == S_OK || hr == S_FALSE {
        Ok(ComScope(true))
    } else if hr == RPC_E_CHANGED_MODE {
        Ok(ComScope(false))
    } else {
        Err(io::Error::other(format!("CoInitializeEx STA failed: {hr:?}")))
    }
}

#[cfg(windows)]
fn generate_video_jpeg_shell(src_path: &Path, dst_path: &Path, max_edge: u32) -> io::Result<()> {
    let src = src_path.to_path_buf();
    let dst = dst_path.to_path_buf();
    let handle = std::thread::Builder::new()
        .name("aare-shell-thumb".into())
        .spawn(move || generate_video_jpeg_shell_sta(&src, &dst, max_edge))
        .map_err(|e| io::Error::other(format!("spawn STA thumb thread failed: {e}")))?;
    handle
        .join()
        .map_err(|_| io::Error::other("STA thumb thread panicked"))?
}

#[cfg(windows)]
fn generate_video_jpeg_shell_sta(src_path: &Path, dst_path: &Path, max_edge: u32) -> io::Result<()> {
    use windows::{
        core::HSTRING,
        Win32::{
            Foundation::SIZE,
            Graphics::{
                Gdi::{DeleteObject, HBITMAP, HGDIOBJ, HPALETTE},
                Imaging::{
                    CLSID_WICImagingFactory, IWICBitmapSource, IWICImagingFactory,
                    WICBitmapIgnoreAlpha,
                },
            },
            System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER},
            UI::Shell::{
                IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF,
                SIIGBF_BIGGERSIZEOK, SIIGBF_THUMBNAILONLY,
            },
        },
    };

    struct HBitmapGuard(HBITMAP);
    impl Drop for HBitmapGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    let _ = DeleteObject(HGDIOBJ(self.0.0));
                }
            }
        }
    }

    unsafe {
        let _com = init_com_sta()?;
        let shell_factory: IShellItemImageFactory =
            SHCreateItemFromParsingName(&HSTRING::from(src_path.as_os_str()), None)
                .map_err(map_win_err)?;
        let target = max_edge.max(1) as i32;
        let raw_hbmp = shell_factory
            .GetImage(
                SIZE {
                    cx: target,
                    cy: target,
                },
                SIIGBF(SIIGBF_THUMBNAILONLY.0 | SIIGBF_BIGGERSIZEOK.0),
            )
            .map_err(map_win_err)?;
        let _hbmp_guard = HBitmapGuard(raw_hbmp);

        let factory: IWICImagingFactory =
            CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)
                .map_err(map_win_err)?;
        let wic_bmp: IWICBitmapSource = factory
            .CreateBitmapFromHBITMAP(raw_hbmp, HPALETTE::default(), WICBitmapIgnoreAlpha)
            .map_err(map_win_err)?
            .into();
        encode_wic_source_to_jpeg(&factory, &wic_bmp, dst_path, max_edge)
    }
}

#[cfg(not(windows))]
fn generate_jpeg_wic(_src_path: &Path, _dst_path: &Path, _max_edge: u32, _camera: bool) -> io::Result<()> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "WIC thumbnail generation is only implemented on Windows",
    ))
}

#[cfg(not(windows))]
fn generate_video_jpeg_shell(_src_path: &Path, _dst_path: &Path, _max_edge: u32) -> io::Result<()> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "Shell video thumbnail extraction is only implemented on Windows",
    ))
}

fn scaled_dimensions(src_w: u32, src_h: u32, max_edge: u32) -> (u32, u32) {
    let long = src_w.max(src_h);
    if long <= max_edge || max_edge == 0 {
        return (src_w.max(1), src_h.max(1));
    }
    if src_w >= src_h {
        let h = ((u64::from(src_h) * u64::from(max_edge) + u64::from(src_w) / 2) / u64::from(src_w))
            .max(1) as u32;
        (max_edge, h)
    } else {
        let w = ((u64::from(src_w) * u64::from(max_edge) + u64::from(src_h) / 2) / u64::from(src_h))
            .max(1) as u32;
        (w, max_edge)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn width_tier_normalizes_to_three_tiers() {
        assert_eq!(normalize_width_tier(None), THUMB_SMALL_PX);
        assert_eq!(normalize_width_tier(Some("w=120")), THUMB_SMALL_PX);
        assert_eq!(normalize_width_tier(Some("w=360")), THUMB_SMALL_PX);
        assert_eq!(normalize_width_tier(Some("foo=1&w=480")), THUMB_SMALL_PX);
        assert_eq!(normalize_width_tier(Some("w=800")), THUMB_COVER_PX);
        assert_eq!(normalize_width_tier(Some("w=960")), THUMB_COVER_PX);
        assert_eq!(normalize_width_tier(Some("w=1120")), THUMB_COVER_PX);
        assert_eq!(normalize_width_tier(Some("w=1200")), THUMB_PREVIEW_PX);
        assert_eq!(normalize_width_tier(Some("w=1600")), THUMB_PREVIEW_PX);
        assert_eq!(normalize_width_tier(Some("w=4096")), THUMB_PREVIEW_PX);
        assert_eq!(normalize_width_tier(Some("w=bad")), THUMB_SMALL_PX);
    }

    #[test]
    fn sensor_dimensions_and_scaling_are_bounded_before_decode() {
        assert!(validate_dimensions(15_000, 10_000).is_ok());
        assert!(validate_dimensions(0, 10).is_err());
        assert!(validate_dimensions(20_000, 10_000).is_err());
        assert!(validate_dimensions(u32::MAX, u32::MAX).is_err());
        assert_eq!(scaled_dimensions(8_192, 5_120, 4_096), (4_096, 2_560));
    }

    #[test]
    fn scaled_dimensions_preserve_aspect_without_upscale() {
        assert_eq!(scaled_dimensions(3840, 2160, 360), (360, 203));
        assert_eq!(scaled_dimensions(2160, 3840, 360), (203, 360));
        assert_eq!(scaled_dimensions(320, 240, 360), (320, 240));
        assert_eq!(scaled_dimensions(3840, 2160, THUMB_COVER_PX), (960, 540));
        assert_eq!(scaled_dimensions(3840, 2160, 1600), (1600, 900));
    }

    #[cfg(windows)]
    #[test]
    fn wic_generates_persistent_cached_jpeg_thumbnail_from_png() {
        let icon = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("icons/icon.png");
        assert!(icon.is_file());
        let temp_cache = std::env::temp_dir().join(format!("rhine_thumb_test_{}", Uuid::new_v4()));
        let pipeline = ThumbPipeline::default();

        let bytes1 = get_or_generate_jpeg(
            &pipeline,
            &temp_cache,
            &icon,
            None,
            THUMB_SMALL_PX,
            MediaThumbKind::Image,
        )
        .unwrap();
        assert!(bytes1.starts_with(&[0xFF, 0xD8, 0xFF]));

        // Warm hit should return identical bytes from disk even if many threads race.
        let threads: Vec<_> = (0..6)
            .map(|_| {
                let c = temp_cache.clone();
                let i = icon.clone();
                std::thread::spawn(move || {
                    let local_pipe = ThumbPipeline::default();
                    get_or_generate_jpeg(
                        &local_pipe,
                        &c,
                        &i,
                        None,
                        THUMB_SMALL_PX,
                        MediaThumbKind::Image,
                    )
                    .unwrap()
                })
            })
            .collect();
        for t in threads {
            let b = t.join().unwrap();
            assert_eq!(b, bytes1);
        }

        let _ = fs::remove_dir_all(&temp_cache);
    }
}
