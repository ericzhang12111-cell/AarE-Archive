use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

#[derive(Debug, Default, Clone)]
pub(super) struct ExtractedMeta {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    pub track_no: Option<i64>,
    pub disc_no: Option<i64>,
    pub year: Option<i64>,
    pub genre: Option<String>,
    pub duration_us: Option<i64>,
    pub sample_rate: Option<i64>,
    pub channels: Option<i64>,
    pub bit_depth: Option<i64>,
    pub rg_track_gain: Option<f64>,
    pub rg_track_peak: Option<f64>,
    pub rg_album_gain: Option<f64>,
    pub rg_album_peak: Option<f64>,
    pub camera_make: Option<String>,
    pub camera_model: Option<String>,
    pub lens: Option<String>,
    pub captured_at: Option<String>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub art_key: Option<String>,
}

impl ExtractedMeta {
    fn is_empty(&self) -> bool {
        self.title.is_none()
            && self.artist.is_none()
            && self.album.is_none()
            && self.album_artist.is_none()
            && self.track_no.is_none()
            && self.disc_no.is_none()
            && self.year.is_none()
            && self.genre.is_none()
            && self.duration_us.is_none()
            && self.sample_rate.is_none()
            && self.channels.is_none()
            && self.bit_depth.is_none()
            && self.rg_track_gain.is_none()
            && self.rg_track_peak.is_none()
            && self.rg_album_gain.is_none()
            && self.rg_album_peak.is_none()
            && self.camera_make.is_none()
            && self.camera_model.is_none()
            && self.lens.is_none()
            && self.captured_at.is_none()
            && self.width.is_none()
            && self.height.is_none()
            && self.art_key.is_none()
    }
}

pub(super) fn clean_tag_text(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_matches('\0').trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

pub(super) fn parse_year_str(raw: &str) -> Option<i64> {
    let digits: String = raw
        .trim()
        .chars()
        .skip_while(|c| !c.is_ascii_digit())
        .take(4)
        .collect();
    if digits.len() != 4 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let y: i64 = digits.parse().ok()?;
    (1900..=2100).contains(&y).then_some(y)
}

pub(super) fn parse_track_or_disc(raw: &str) -> Option<i64> {
    let head = raw.trim().split(['/', '-', ' ']).next()?.trim();
    let n: i64 = head.parse().ok()?;
    (1..=9999).contains(&n).then_some(n)
}

pub(super) fn parse_rg_db(raw: &str) -> Option<f64> {
    let trimmed = raw.trim();
    let mut end = 0usize;
    for (idx, ch) in trimmed.char_indices() {
        if ch.is_ascii_digit() || matches!(ch, '+' | '-' | '.') {
            end = idx + ch.len_utf8();
        } else {
            break;
        }
    }
    if end == 0 {
        return None;
    }
    let val: f64 = trimmed[..end].parse().ok()?;
    (val.is_finite() && (-40.0..=40.0).contains(&val)).then_some(val)
}

pub(super) fn parse_rg_peak(raw: &str) -> Option<f64> {
    let val: f64 = raw.trim().split_whitespace().next()?.parse().ok()?;
    (val.is_finite() && val > 0.0 && val <= 8.0).then_some(val)
}

fn apply_audio_tag(meta: &mut ExtractedMeta, raw_key: &str, raw_val: &str) {
    let Some(val) = clean_tag_text(raw_val) else {
        return;
    };
    let key = raw_key
        .trim()
        .strip_prefix("TXXX:")
        .or_else(|| raw_key.trim().strip_prefix("----:com.apple.iTunes:"))
        .unwrap_or(raw_key.trim())
        .trim()
        .to_ascii_uppercase();

    match key.as_str() {
        "TITLE" | "TIT2" | "©NAM" => {
            if meta.title.is_none() {
                meta.title = Some(val);
            }
        }
        "ARTIST" | "TPE1" | "©ART" => {
            if meta.artist.is_none() {
                meta.artist = Some(val);
            }
        }
        "ALBUM" | "TALB" | "©ALB" => {
            if meta.album.is_none() {
                meta.album = Some(val);
            }
        }
        "ALBUMARTIST" | "ALBUM ARTIST" | "TPE2" | "AART" => {
            if meta.album_artist.is_none() {
                meta.album_artist = Some(val);
            }
        }
        "TRACKNUMBER" | "TRACK" | "TRCK" | "TRKN" => {
            if meta.track_no.is_none() {
                meta.track_no = parse_track_or_disc(&val);
            }
        }
        "DISCNUMBER" | "DISC" | "TPOS" | "DISK" => {
            if meta.disc_no.is_none() {
                meta.disc_no = parse_track_or_disc(&val);
            }
        }
        "DATE" | "YEAR" | "ORIGINALDATE" | "TYER" | "TDRC" | "©DAY" => {
            if meta.year.is_none() {
                meta.year = parse_year_str(&val);
            }
        }
        "GENRE" | "TCON" | "©GEN" => {
            if meta.genre.is_none() {
                meta.genre = Some(val);
            }
        }
        "REPLAYGAIN_TRACK_GAIN" => {
            if meta.rg_track_gain.is_none() {
                meta.rg_track_gain = parse_rg_db(&val);
            }
        }
        "REPLAYGAIN_TRACK_PEAK" => {
            if meta.rg_track_peak.is_none() {
                meta.rg_track_peak = parse_rg_peak(&val);
            }
        }
        "REPLAYGAIN_ALBUM_GAIN" => {
            if meta.rg_album_gain.is_none() {
                meta.rg_album_gain = parse_rg_db(&val);
            }
        }
        "REPLAYGAIN_ALBUM_PEAK" => {
            if meta.rg_album_peak.is_none() {
                meta.rg_album_peak = parse_rg_peak(&val);
            }
        }
        _ => {}
    }
}

fn parse_flac_vorbis_tags(block: &[u8], meta: &mut ExtractedMeta) {
    if block.len() < 8 {
        return;
    }
    let Ok(vendor_bytes): Result<[u8; 4], _> = block[0..4].try_into() else {
        return;
    };
    let vendor_len = u32::from_le_bytes(vendor_bytes) as usize;
    let Some(list_off) = 4usize.checked_add(vendor_len) else {
        return;
    };
    let Some(count_slice) = list_off.checked_add(4).and_then(|end| block.get(list_off..end)) else {
        return;
    };
    let Ok(count_bytes): Result<[u8; 4], _> = count_slice.try_into() else {
        return;
    };
    let count = u32::from_le_bytes(count_bytes) as usize;
    let mut off = list_off + 4;
    for _ in 0..count.min(4096) {
        let Some(len_slice) = off.checked_add(4).and_then(|end| block.get(off..end)) else {
            break;
        };
        let Ok(len_bytes): Result<[u8; 4], _> = len_slice.try_into() else {
            break;
        };
        let len = u32::from_le_bytes(len_bytes) as usize;
        off += 4;
        let Some(end) = off.checked_add(len) else {
            break;
        };
        let Some(raw) = block.get(off..end) else {
            break;
        };
        off = end;
        let Ok(entry) = std::str::from_utf8(raw) else {
            continue;
        };
        if let Some((k, v)) = entry.split_once('=') {
            apply_audio_tag(meta, k, v);
        }
    }
}

fn extract_flac_fast(file: &mut File) -> Option<(bool, ExtractedMeta)> {
    if file.seek(SeekFrom::Start(0)).is_err() {
        return None;
    }
    let mut magic = [0u8; 4];
    if file.read_exact(&mut magic).is_err() || &magic != b"fLaC" {
        return Some((false, ExtractedMeta::default()));
    }
    let mut meta = ExtractedMeta::default();
    let mut found_front = false;
    loop {
        let mut hdr = [0u8; 4];
        if file.read_exact(&mut hdr).is_err() {
            break;
        }
        let is_last = (hdr[0] & 0x80) != 0;
        let block_type = hdr[0] & 0x7F;
        let block_len = ((hdr[1] as usize) << 16) | ((hdr[2] as usize) << 8) | (hdr[3] as usize);

        if block_type == 0 && block_len >= 34 && block_len <= 1024 {
            let mut buf = vec![0u8; block_len];
            if file.read_exact(&mut buf).is_err() {
                break;
            }
            let sr = ((buf[10] as u32) << 12) | ((buf[11] as u32) << 4) | ((buf[12] as u32) >> 4);
            let ch = (((buf[12] >> 1) & 0x07) + 1) as i64;
            let bps = ((((buf[12] & 0x01) as u32) << 4) | ((buf[13] as u32) >> 4)) + 1;
            let total_samples = (((buf[13] & 0x0F) as u64) << 32)
                | ((buf[14] as u64) << 24)
                | ((buf[15] as u64) << 16)
                | ((buf[16] as u64) << 8)
                | (buf[17] as u64);
            if sr > 0 {
                meta.sample_rate = Some(sr as i64);
                if total_samples > 0 {
                    let dur_us = (total_samples as u128 * 1_000_000u128) / sr as u128;
                    if let Ok(d) = i64::try_from(dur_us) {
                        meta.duration_us = Some(d);
                    }
                }
            }
            meta.channels = Some(ch);
            if bps > 0 {
                meta.bit_depth = Some(bps as i64);
            }
        } else if block_type == 4 && block_len <= 2 * 1024 * 1024 {
            let mut buf = vec![0u8; block_len];
            if file.read_exact(&mut buf).is_err() {
                break;
            }
            parse_flac_vorbis_tags(&buf, &mut meta);
        } else if block_type == 6 && !found_front && block_len <= super::covers::MAX_COVER_BYTES + 4096 {
            // Keep only the content key. Do not create any files or retain artwork in the scan.
            let mut buf = vec![0u8; block_len];
            if file.read_exact(&mut buf).is_err() {
                break;
            }
            if let Some((kind, ext, bytes)) = super::covers::parse_flac_picture_block(&buf) {
                found_front = kind == 3;
                if found_front || meta.art_key.is_none() {
                    meta.art_key = Some(super::covers::art_key(bytes, ext));
                }
            }
        } else if file.seek(SeekFrom::Current(block_len as i64)).is_err() {
            break;
        }

        if is_last {
            break;
        }
    }
    Some((true, meta))
}

#[cfg(feature = "p02-audio")]
fn extract_symphonia_audio(path: &Path, file: File) -> Option<ExtractedMeta> {
    use symphonia::core::codecs::CODEC_TYPE_NULL;
    use symphonia::core::formats::FormatOptions;
    use symphonia::core::io::MediaSourceStream;
    use symphonia::core::meta::{MetadataOptions, StandardTagKey};
    use symphonia::core::probe::Hint;

    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(&ext.to_ascii_lowercase());
    }
    let mut probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .ok()?;

    let mut meta = ExtractedMeta::default();
    if let Some(track) = probed
        .format
        .default_track()
        .filter(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .or_else(|| {
            probed
                .format
                .tracks()
                .iter()
                .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        })
    {
        if let Some(sr) = track.codec_params.sample_rate.filter(|&sr| sr > 0) {
            meta.sample_rate = Some(sr as i64);
            if let Some(frames) = track.codec_params.n_frames {
                let dur_us = (frames as u128 * 1_000_000u128) / sr as u128;
                if let Ok(d) = i64::try_from(dur_us) {
                    meta.duration_us = Some(d);
                }
            }
        }
        if let Some(ch) = track.codec_params.channels.map(|c| c.count() as i64) {
            if ch > 0 {
                meta.channels = Some(ch);
            }
        }
        if let Some(bps) = track.codec_params.bits_per_sample {
            if bps > 0 {
                meta.bit_depth = Some(bps as i64);
            }
        }
    }

    let mut collect_rev = |rev: &symphonia::core::meta::MetadataRevision| {
        if meta.art_key.is_none() {
            meta.art_key = super::covers::preferred_art(rev.visuals())
                .map(|(ext, bytes)| super::covers::art_key(bytes, ext));
        }
        for tag in rev.tags() {
            let val = tag.value.to_string();
            if let Some(std_key) = tag.std_key {
                let mapped = match std_key {
                    StandardTagKey::TrackTitle => Some("TITLE"),
                    StandardTagKey::Artist => Some("ARTIST"),
                    StandardTagKey::Album => Some("ALBUM"),
                    StandardTagKey::AlbumArtist => Some("ALBUMARTIST"),
                    StandardTagKey::TrackNumber => Some("TRACKNUMBER"),
                    StandardTagKey::DiscNumber => Some("DISCNUMBER"),
                    StandardTagKey::Date | StandardTagKey::ReleaseDate => Some("DATE"),
                    StandardTagKey::Genre => Some("GENRE"),
                    StandardTagKey::ReplayGainTrackGain => Some("REPLAYGAIN_TRACK_GAIN"),
                    StandardTagKey::ReplayGainTrackPeak => Some("REPLAYGAIN_TRACK_PEAK"),
                    StandardTagKey::ReplayGainAlbumGain => Some("REPLAYGAIN_ALBUM_GAIN"),
                    StandardTagKey::ReplayGainAlbumPeak => Some("REPLAYGAIN_ALBUM_PEAK"),
                    _ => None,
                };
                if let Some(k) = mapped {
                    apply_audio_tag(&mut meta, k, &val);
                    continue;
                }
            }
            apply_audio_tag(&mut meta, &tag.key, &val);
        }
    };

    if let Some(rev) = probed.metadata.get().and_then(|m| m.current().cloned()) {
        collect_rev(&rev);
    }
    let _ = probed.format.metadata().skip_to_latest();
    if let Some(rev) = probed.format.metadata().current() {
        collect_rev(rev);
    }

    (!meta.is_empty()).then_some(meta)
}

fn read_u16(bytes: &[u8], off: usize, le: bool) -> Option<u16> {
    let s: [u8; 2] = bytes.get(off..off + 2)?.try_into().ok()?;
    Some(if le {
        u16::from_le_bytes(s)
    } else {
        u16::from_be_bytes(s)
    })
}

fn read_u32(bytes: &[u8], off: usize, le: bool) -> Option<u32> {
    let s: [u8; 4] = bytes.get(off..off + 4)?.try_into().ok()?;
    Some(if le {
        u32::from_le_bytes(s)
    } else {
        u32::from_be_bytes(s)
    })
}

fn read_be_u16(bytes: &[u8], off: usize) -> Option<u16> {
    read_u16(bytes, off, false)
}

fn read_be_u32(bytes: &[u8], off: usize) -> Option<u32> {
    read_u32(bytes, off, false)
}

fn read_le_u16(bytes: &[u8], off: usize) -> Option<u16> {
    read_u16(bytes, off, true)
}

fn read_le_u32(bytes: &[u8], off: usize) -> Option<u32> {
    read_u32(bytes, off, true)
}

fn read_ascii(bytes: &[u8], start: usize, count: usize) -> Option<String> {
    let slice = bytes.get(start..start.checked_add(count)?)?;
    let end = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
    let text = String::from_utf8_lossy(&slice[..end]).trim().to_owned();
    (!text.is_empty()).then_some(text)
}

struct IfdVal {
    tag_type: u16,
    count: u32,
    offset: usize,
}

fn read_ifd(bytes: &[u8], tiff_start: usize, rel: usize, le: bool) -> Vec<(u16, IfdVal)> {
    let mut out = Vec::new();
    let ifd_pos = match tiff_start.checked_add(rel) {
        Some(p) if rel > 0 => p,
        _ => return out,
    };
    let Some(raw_count) = read_u16(bytes, ifd_pos, le) else {
        return out;
    };
    let count = (raw_count as usize).min(256);
    let mut pos = ifd_pos + 2;
    for _ in 0..count {
        if pos + 12 > bytes.len() {
            break;
        }
        let Some(tag) = read_u16(bytes, pos, le) else {
            break;
        };
        let Some(tag_type) = read_u16(bytes, pos + 2, le) else {
            break;
        };
        let Some(val_count) = read_u32(bytes, pos + 4, le) else {
            break;
        };
        let elem_size: usize = match tag_type {
            1 | 2 | 7 => 1,
            3 => 2,
            4 => 4,
            5 | 10 => 8,
            _ => 0,
        };
        if elem_size > 0 && val_count > 0 {
            if let Some(total) = elem_size.checked_mul(val_count as usize) {
                if total <= 4 {
                    out.push((
                        tag,
                        IfdVal {
                            tag_type,
                            count: val_count,
                            offset: pos + 8,
                        },
                    ));
                } else if let Some(val_rel) = read_u32(bytes, pos + 8, le) {
                    if let Some(abs) = tiff_start.checked_add(val_rel as usize) {
                        if abs.checked_add(total).is_some_and(|e| e <= bytes.len()) {
                            out.push((
                                tag,
                                IfdVal {
                                    tag_type,
                                    count: val_count,
                                    offset: abs,
                                },
                            ));
                        }
                    }
                }
            }
        }
        pos += 12;
    }
    out
}

fn parse_tiff_photo_meta(bytes: &[u8], tiff_start: usize, meta: &mut ExtractedMeta) {
    let Some(hdr) = bytes.get(tiff_start..tiff_start + 8) else {
        return;
    };
    let le = match (hdr[0], hdr[1]) {
        (b'I', b'I') => true,
        (b'M', b'M') => false,
        _ => return,
    };
    if read_u16(bytes, tiff_start + 2, le) != Some(42) {
        return;
    }
    let Some(first_rel) = read_u32(bytes, tiff_start + 4, le) else {
        return;
    };
    let ifd0 = read_ifd(bytes, tiff_start, first_rel as usize, le);
    let mut exif_rel: Option<usize> = None;

    for (tag, val) in &ifd0 {
        match *tag {
            0x0100 if meta.width.is_none() => {
                let w = match val.tag_type {
                    3 => read_u16(bytes, val.offset, le).map(i64::from),
                    4 => read_u32(bytes, val.offset, le).map(i64::from),
                    _ => None,
                };
                if w.is_some_and(|x| x > 0) {
                    meta.width = w;
                }
            }
            0x0101 if meta.height.is_none() => {
                let h = match val.tag_type {
                    3 => read_u16(bytes, val.offset, le).map(i64::from),
                    4 => read_u32(bytes, val.offset, le).map(i64::from),
                    _ => None,
                };
                if h.is_some_and(|x| x > 0) {
                    meta.height = h;
                }
            }
            0x010F if val.tag_type == 2 && meta.camera_make.is_none() => {
                meta.camera_make = read_ascii(bytes, val.offset, val.count as usize);
            }
            0x0110 if val.tag_type == 2 && meta.camera_model.is_none() => {
                meta.camera_model = read_ascii(bytes, val.offset, val.count as usize);
            }
            0x0132 if val.tag_type == 2 && meta.captured_at.is_none() => {
                meta.captured_at = read_ascii(bytes, val.offset, val.count as usize);
                if meta.year.is_none() {
                    meta.year = meta.captured_at.as_deref().and_then(parse_year_str);
                }
            }
            0x8769 => {
                exif_rel = match val.tag_type {
                    4 => read_u32(bytes, val.offset, le).map(|v| v as usize),
                    3 => read_u16(bytes, val.offset, le).map(|v| v as usize),
                    _ => None,
                };
            }
            _ => {}
        }
    }

    if let Some(rel) = exif_rel {
        for (tag, val) in read_ifd(bytes, tiff_start, rel, le) {
            match tag {
                0x9003 if val.tag_type == 2 => {
                    if let Some(dt) = read_ascii(bytes, val.offset, val.count as usize) {
                        if let Some(y) = parse_year_str(&dt) {
                            meta.year = Some(y);
                        }
                        meta.captured_at = Some(dt);
                    }
                }
                0xA434 if val.tag_type == 2 && meta.lens.is_none() => {
                    meta.lens = read_ascii(bytes, val.offset, val.count as usize);
                }
                _ => {}
            }
        }
    }
}

fn extract_photo_fast(file: &mut File) -> Option<ExtractedMeta> {
    if file.seek(SeekFrom::Start(0)).is_err() {
        return None;
    }
    const MAX_HEAD: usize = 128 * 1024;
    let mut bytes = Vec::with_capacity(4096);
    if file.take(MAX_HEAD as u64).read_to_end(&mut bytes).is_err() || bytes.len() < 10 {
        return None;
    }

    let mut meta = ExtractedMeta::default();

    // PNG: signature 89 50 4E 47 0D 0A 1A 0A + IHDR / optional eXIf
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        let mut pos = 8usize;
        while pos + 12 <= bytes.len() {
            let Some(chunk_len) = read_be_u32(&bytes, pos).map(|n| n as usize) else {
                break;
            };
            let chunk_type = &bytes[pos + 4..pos + 8];
            let data_off = pos + 8;
            if chunk_type == b"IHDR" && chunk_len >= 8 && data_off + 8 <= bytes.len() {
                meta.width = read_be_u32(&bytes, data_off).map(i64::from);
                meta.height = read_be_u32(&bytes, data_off + 4).map(i64::from);
            } else if chunk_type == b"eXIf" && data_off + chunk_len <= bytes.len() {
                parse_tiff_photo_meta(&bytes, data_off, &mut meta);
            } else if chunk_type == b"IDAT" || chunk_type == b"IEND" {
                break;
            }
            let Some(next) = data_off.checked_add(chunk_len).and_then(|n| n.checked_add(4)) else {
                break;
            };
            pos = next;
        }
        return (!meta.is_empty()).then_some(meta);
    }

    // JPEG: SOI 0xFF 0xD8
    if bytes[0] == 0xFF && bytes[1] == 0xD8 {
        let mut pos = 2usize;
        while pos + 4 <= bytes.len() {
            if bytes[pos] != 0xFF {
                break;
            }
            while pos < bytes.len() && bytes[pos] == 0xFF {
                pos += 1;
            }
            if pos >= bytes.len() {
                break;
            }
            let marker = bytes[pos];
            pos += 1;
            if marker == 0xDA || marker == 0xD9 {
                break;
            }
            if marker == 0x00 || marker == 0x01 || (0xD0..=0xD8).contains(&marker) {
                continue;
            }
            let Some(seg_len) = read_be_u16(&bytes, pos).map(|n| n as usize) else {
                break;
            };
            if seg_len < 2 || pos + seg_len > bytes.len() {
                break;
            }
            if marker == 0xE1 && seg_len >= 8 && bytes.get(pos + 2..pos + 8) == Some(b"Exif\0\0") {
                parse_tiff_photo_meta(&bytes, pos + 8, &mut meta);
            } else if matches!(
                marker,
                0xC0 | 0xC1 | 0xC2 | 0xC3 | 0xC5 | 0xC6 | 0xC7 | 0xC9 | 0xCA | 0xCB | 0xCD | 0xCE | 0xCF
            ) && seg_len >= 7
                && meta.width.is_none()
            {
                meta.height = read_be_u16(&bytes, pos + 3).map(i64::from);
                meta.width = read_be_u16(&bytes, pos + 5).map(i64::from);
            }
            pos += seg_len;
        }
        return (!meta.is_empty()).then_some(meta);
    }

    // TIFF / DNG
    if bytes.starts_with(b"II*\0") || bytes.starts_with(b"MM\0*") {
        parse_tiff_photo_meta(&bytes, 0, &mut meta);
        return (!meta.is_empty()).then_some(meta);
    }

    // WebP: RIFF....WEBP
    if bytes.len() >= 30 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        let chunk = &bytes[12..16];
        if chunk == b"VP8X" && bytes.len() >= 30 {
            let w = 1 + ((bytes[24] as u32) | ((bytes[25] as u32) << 8) | ((bytes[26] as u32) << 16));
            let h = 1 + ((bytes[27] as u32) | ((bytes[28] as u32) << 8) | ((bytes[29] as u32) << 16));
            meta.width = Some(w as i64);
            meta.height = Some(h as i64);
        } else if chunk == b"VP8 " && bytes.len() >= 30 && bytes[23] == 0x9D && bytes[24] == 0x01 && bytes[25] == 0x2A {
            if let (Some(w), Some(h)) = (read_le_u16(&bytes, 26), read_le_u16(&bytes, 28)) {
                meta.width = Some((w & 0x3FFF) as i64);
                meta.height = Some((h & 0x3FFF) as i64);
            }
        } else if chunk == b"VP8L" && bytes.len() >= 25 && bytes[20] == 0x2F {
            if let Some(bits) = read_le_u32(&bytes, 21) {
                meta.width = Some(((bits & 0x3FFF) + 1) as i64);
                meta.height = Some((((bits >> 14) & 0x3FFF) + 1) as i64);
            }
        }
        return (!meta.is_empty()).then_some(meta);
    }

    // GIF
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        meta.width = read_le_u16(&bytes, 6).map(i64::from);
        meta.height = read_le_u16(&bytes, 8).map(i64::from);
        return (!meta.is_empty()).then_some(meta);
    }

    // BMP
    if bytes.starts_with(b"BM") && bytes.len() >= 26 {
        meta.width = read_le_u32(&bytes, 18).map(i64::from);
        if let Some(h_raw) = read_le_u32(&bytes, 22) {
            meta.height = Some((h_raw as i32).unsigned_abs() as i64);
        }
        return (!meta.is_empty()).then_some(meta);
    }

    None
}

pub(super) fn extract_from_open_file(path: &Path, kind: &str, file: &mut File) -> Option<ExtractedMeta> {
    if kind == "photo" {
        return extract_photo_fast(file);
    }
    if kind == "audio" {
        let is_flac = path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("flac"));
        if is_flac {
            if let Some((true, meta)) = extract_flac_fast(file) {
                return (!meta.is_empty()).then_some(meta);
            }
        }
        #[cfg(feature = "p02-audio")]
        {
            if let Ok(cloned) = file.try_clone() {
                if let Some(mut sym) = {
                    let mut c = cloned;
                    let _ = c.seek(SeekFrom::Start(0));
                    extract_symphonia_audio(path, c)
                } {
                    let _ = &mut sym;
                    return Some(sym);
                }
            }
        }
    }
    None
}
