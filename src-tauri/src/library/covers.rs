use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::{MetadataOptions, StandardVisualKey};
use symphonia::core::probe::Hint;

pub(super) const MAX_COVER_BYTES: usize = 8 * 1024 * 1024;
const CACHE_EXTS: &[&str] = &["jpg", "png", "webp"];

fn ext_for_cover(mime: &str, bytes: &[u8]) -> Option<&'static str> {
    let m = mime.trim().to_ascii_lowercase();
    if m == "image/jpeg" || m == "image/jpg" {
        return Some("jpg");
    }
    if m == "image/png" {
        return Some("png");
    }
    if m == "image/webp" {
        return Some("webp");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("jpg");
    }
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        return Some("png");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("webp");
    }
    None
}

fn read_u32_be(slice: &[u8]) -> Option<u32> {
    let arr: [u8; 4] = slice.try_into().ok()?;
    Some(u32::from_be_bytes(arr))
}

pub(super) fn parse_flac_picture_block(block: &[u8]) -> Option<(u32, &'static str, &[u8])> {
    let pic_type = read_u32_be(block.get(0..4)?)?;
    let mime_len = read_u32_be(block.get(4..8)?)? as usize;
    let mime_end = 8usize.checked_add(mime_len)?;
    let mime = std::str::from_utf8(block.get(8..mime_end)?).unwrap_or("");
    let desc_len = read_u32_be(block.get(mime_end..mime_end.checked_add(4)?)?)? as usize;
    let desc_end = mime_end.checked_add(4)?.checked_add(desc_len)?;
    let data_len_off = desc_end.checked_add(16)?;
    let data_len = read_u32_be(block.get(data_len_off..data_len_off.checked_add(4)?)?)? as usize;
    let data_start = data_len_off.checked_add(4)?;
    let data_end = data_start.checked_add(data_len)?;
    let img = block.get(data_start..data_end)?;
    if img.is_empty() || img.len() > MAX_COVER_BYTES {
        return None;
    }
    let ext = ext_for_cover(mime, img)?;
    Some((pic_type, ext, img))
}

fn extract_flac_picture(audio_path: &Path) -> (bool, Option<(&'static str, Vec<u8>)>) {
    let Ok(mut file) = File::open(audio_path) else {
        return (false, None);
    };
    let mut magic = [0u8; 4];
    if file.read_exact(&mut magic).is_err() || &magic != b"fLaC" {
        return (false, None);
    }

    let mut fallback: Option<(&'static str, Vec<u8>)> = None;
    loop {
        let mut hdr = [0u8; 4];
        if file.read_exact(&mut hdr).is_err() {
            break;
        }
        let is_last = (hdr[0] & 0x80) != 0;
        let block_type = hdr[0] & 0x7F;
        let block_len = ((hdr[1] as usize) << 16) | ((hdr[2] as usize) << 8) | (hdr[3] as usize);

        if block_type == 6 && block_len > 32 && block_len <= MAX_COVER_BYTES + 4096 {
            let mut buf = vec![0u8; block_len];
            if file.read_exact(&mut buf).is_err() {
                break;
            }
            if let Some((pic_type, ext, slice)) = parse_flac_picture_block(&buf) {
                if pic_type == 3 {
                    return (true, Some((ext, slice.to_vec())));
                }
                if fallback.is_none() {
                    fallback = Some((ext, slice.to_vec()));
                }
            }
        } else if file.seek(SeekFrom::Current(block_len as i64)).is_err() {
            break;
        }

        if is_last {
            break;
        }
    }
    (true, fallback)
}

pub(super) fn art_key(bytes: &[u8], ext: &str) -> String {
    let hash = blake3::hash(bytes).to_hex();
    format!("art-{}.{ext}", &hash[..24])
}

pub(super) fn preferred_art(
    visuals: &[symphonia::core::meta::Visual],
) -> Option<(&'static str, &[u8])> {
    let preferred = visuals
        .iter()
        .find(|v| v.usage == Some(StandardVisualKey::FrontCover))
        .or_else(|| visuals.first())?;
    if preferred.data.is_empty() || preferred.data.len() > MAX_COVER_BYTES {
        return None;
    }
    let ext = ext_for_cover(&preferred.media_type, &preferred.data)?;
    Some((ext, &preferred.data))
}

fn extract_symphonia_picture(audio_path: &Path) -> Option<(&'static str, Vec<u8>)> {
    let file = File::open(audio_path).ok()?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = audio_path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    let mut probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .ok()?;

    if let Some(rev) = probed.metadata.get().and_then(|m| m.current().cloned()) {
        if let Some((ext, bytes)) = preferred_art(rev.visuals()) {
            return Some((ext, bytes.to_vec()));
        }
    }
    if let Some(rev) = probed.format.metadata().current() {
        if let Some((ext, bytes)) = preferred_art(rev.visuals()) {
            return Some((ext, bytes.to_vec()));
        }
    }
    None
}

fn is_safe_cache_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 128
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn negative_cover_cache() -> &'static Mutex<HashSet<String>> {
    static CACHE: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashSet::new()))
}

fn ref_cover_cache() -> &'static Mutex<HashMap<String, PathBuf>> {
    static CACHE: OnceLock<Mutex<HashMap<String, PathBuf>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(super) fn clear_negative_cover_cache() {
    if let Ok(mut neg) = negative_cover_cache().lock() {
        neg.clear();
    }
    if let Ok(mut refs) = ref_cover_cache().lock() {
        refs.clear();
    }
}

fn write_atomic_bytes(cache_dir: &Path, target: &Path, stem: &str, bytes: &[u8]) -> Option<()> {
    if target.is_file() {
        return Some(());
    }
    static TMP_SEQ: AtomicU64 = AtomicU64::new(1);
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = cache_dir.join(format!("{stem}.{}.{seq}.tmp", std::process::id()));
    if fs::write(&tmp, bytes).is_err() {
        let _ = fs::remove_file(&tmp);
        return None;
    }
    if fs::rename(&tmp, target).is_err() {
        let _ = fs::remove_file(&tmp);
        if target.is_file() {
            return Some(());
        }
        return None;
    }
    Some(())
}

fn resolve_ref_pointer(cache_dir: &Path, cache_key: &str) -> Option<PathBuf> {
    let ref_path = cache_dir.join(format!("{cache_key}.ref"));
    let raw = fs::read_to_string(&ref_path).ok()?;
    let fname = raw.trim();
    if fname.is_empty()
        || !fname.starts_with("art-")
        || fname.contains(['/', '\\', '\0'])
        || fname.contains("..")
    {
        return None;
    }
    let resolved = cache_dir.join(fname);
    resolved.is_file().then_some(resolved)
}

/// Extract embedded front cover art from an audio file into content-addressed
/// `<cache_dir>/art-<hash24>.<ext>` referenced by `<cache_dir>/<cache_key>.ref`,
/// returning immediately if already cached on disk (or known coverless in memory).
pub(super) fn extract_audio_cover_cached(
    cache_dir: &Path,
    audio_path: &Path,
    cache_key: &str,
) -> Option<PathBuf> {
    if !is_safe_cache_key(cache_key) {
        return None;
    }

    if let Ok(refs) = ref_cover_cache().lock() {
        if let Some(p) = refs.get(cache_key) {
            if p.parent() == Some(cache_dir) && p.is_file() {
                return Some(p.clone());
            }
        }
    }

    if let Some(resolved) = resolve_ref_pointer(cache_dir, cache_key) {
        if let Ok(mut refs) = ref_cover_cache().lock() {
            if refs.len() >= 16384 {
                refs.clear();
            }
            refs.insert(cache_key.to_owned(), resolved.clone());
        }
        return Some(resolved);
    }

    for ext in CACHE_EXTS {
        let candidate = cache_dir.join(format!("{cache_key}.{ext}"));
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    if let Ok(neg) = negative_cover_cache().lock() {
        if neg.contains(cache_key) {
            return None;
        }
    }

    let is_flac = audio_path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("flac"));

    let extracted = if is_flac {
        let (valid_flac, pic) = extract_flac_picture(audio_path);
        if pic.is_some() {
            pic
        } else if valid_flac {
            None
        } else {
            extract_symphonia_picture(audio_path)
        }
    } else {
        extract_symphonia_picture(audio_path)
    };

    let Some((ext, bytes)) = extracted else {
        if let Ok(mut neg) = negative_cover_cache().lock() {
            if neg.len() >= 8192 {
                neg.clear();
            }
            neg.insert(cache_key.to_owned());
        }
        return None;
    };

    fs::create_dir_all(cache_dir).ok()?;
    let art_name = art_key(&bytes, ext);
    let target = cache_dir.join(&art_name);
    write_atomic_bytes(cache_dir, &target, &art_name, &bytes)?;

    let ref_path = cache_dir.join(format!("{cache_key}.ref"));
    let _ = write_atomic_bytes(cache_dir, &ref_path, cache_key, art_name.as_bytes());
    if let Ok(mut refs) = ref_cover_cache().lock() {
        if refs.len() >= 16384 {
            refs.clear();
        }
        refs.insert(cache_key.to_owned(), target.clone());
    }
    Some(target)
}
