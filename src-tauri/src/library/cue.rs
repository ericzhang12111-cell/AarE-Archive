use std::collections::{HashMap, HashSet};
use std::path::Path;

use super::metadata::{clean_tag_text, parse_rg_db, parse_rg_peak, parse_year_str};

#[derive(Debug, Clone)]
pub(super) struct ParsedCueTrack {
    pub track_no: i64,
    pub title: String,
    pub artist: Option<String>,
    pub file_ref: String,
    pub start_ticks: u64,
    pub end_ticks: Option<u64>,
    pub timebase_den: u32,
    pub rg_track_gain: Option<f64>,
    pub rg_track_peak: Option<f64>,
}

#[derive(Debug, Clone)]
pub(super) struct ParsedCueSheet {
    pub album_title: Option<String>,
    pub album_performer: Option<String>,
    pub year: Option<i64>,
    pub tracks: Vec<ParsedCueTrack>,
}

#[derive(Default)]
struct DraftTrack {
    track_no: i64,
    title: String,
    artist: Option<String>,
    file_ref: String,
    start_ticks: Option<u64>,
    rg_track_gain: Option<f64>,
    rg_track_peak: Option<f64>,
}

pub(super) fn parse_cue_time_to_ticks(raw: &str) -> Option<u64> {
    let mut parts = raw.trim().split(':');
    let mm: u64 = parts.next()?.parse().ok()?;
    let ss: u64 = parts.next()?.parse().ok()?;
    let ff: u64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() || ss >= 60 || ff >= 75 {
        return None;
    }
    Some((mm.checked_mul(60)?.checked_add(ss))?.checked_mul(75)?.checked_add(ff)?)
}

fn unquote(raw: &str) -> String {
    let t = raw.trim();
    if t.len() >= 2
        && ((t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\'') && t.ends_with('\'')))
    {
        return t[1..t.len() - 1].to_owned();
    }
    t.to_owned()
}

fn parse_file_ref(line: &str) -> Option<String> {
    let trimmed = line.trim();
    let rest = trimmed
        .strip_prefix("FILE")
        .or_else(|| trimmed.strip_prefix("file"))
        .or_else(|| {
            let head = trimmed.get(0..4)?;
            head.eq_ignore_ascii_case("FILE").then_some(&trimmed[4..])
        })?
        .trim_start();
    if rest.is_empty() {
        return None;
    }
    let extracted = if let Some(inner) = rest.strip_prefix('"') {
        let end = inner.find('"')?;
        inner[..end].trim().to_owned()
    } else if let Some(inner) = rest.strip_prefix('\'') {
        let end = inner.find('\'')?;
        inner[..end].trim().to_owned()
    } else {
        rest.split_whitespace().next()?.trim().to_owned()
    };
    if extracted.is_empty() {
        return None;
    }
    // Reject traversal or absolute references.
    // The resolver is directory-local. Never silently reinterpret subfolders,
    // drive-relative names or a Windows path on another platform.
    let name = extracted.strip_prefix("./").or_else(|| extracted.strip_prefix(".\\"))
        .unwrap_or(&extracted);
    if name.is_empty() || matches!(name, "." | "..") || name.contains(['/', '\\', ':', '\0']) {
        return None;
    }
    Some(name.to_owned())
}

fn split_cue_kv(line: &str) -> Option<(&str, &str)> {
    let trimmed = line.trim();
    let idx = trimmed.find(char::is_whitespace)?;
    Some((&trimmed[..idx], trimmed[idx..].trim_start()))
}

pub(super) fn parse_cue_bytes(bytes: &[u8]) -> ParsedCueSheet {
    let text = crate::text_decode::decode_text_bytes(bytes);
    let mut album_title: Option<String> = None;
    let mut album_performer: Option<String> = None;
    let mut year: Option<i64> = None;
    let mut current_file = String::new();
    let mut drafts: Vec<DraftTrack> = Vec::new();
    let mut active: Option<DraftTrack> = None;

    for raw_line in text.lines() {
        let line = raw_line.trim().trim_start_matches('\u{FEFF}');
        if line.is_empty() {
            continue;
        }
        let (kw, rest) = split_cue_kv(line).unwrap_or((line, ""));
        if kw.eq_ignore_ascii_case("REM") {
            if let Some((rk, rv)) = split_cue_kv(rest) {
                if rk.eq_ignore_ascii_case("DATE") && year.is_none() {
                    year = parse_year_str(&unquote(rv));
                } else if rk.eq_ignore_ascii_case("REPLAYGAIN_TRACK_GAIN") {
                    if let Some(t) = active.as_mut() {
                        t.rg_track_gain = parse_rg_db(&unquote(rv));
                    }
                } else if rk.eq_ignore_ascii_case("REPLAYGAIN_TRACK_PEAK") {
                    if let Some(t) = active.as_mut() {
                        t.rg_track_peak = parse_rg_peak(&unquote(rv));
                    }
                }
            }
            continue;
        }
        if kw.eq_ignore_ascii_case("FILE") {
            if let Some(prev) = active.take() {
                drafts.push(prev);
            }
            current_file = parse_file_ref(line).unwrap_or_default();
            continue;
        }
        if kw.eq_ignore_ascii_case("TRACK") {
            if let Some(prev) = active.take() {
                drafts.push(prev);
            }
            let mut toks = rest.split_whitespace();
            if let (Some(num_str), Some(kind_str)) = (toks.next(), toks.next()) {
                if kind_str.eq_ignore_ascii_case("AUDIO") {
                    if let Ok(track_no) = num_str.parse::<i64>() {
                        if (1..=999).contains(&track_no) {
                            active = Some(DraftTrack {
                                track_no,
                                title: format!("TRACK {:02}", track_no),
                                artist: album_performer.clone(),
                                file_ref: current_file.clone(),
                                ..Default::default()
                            });
                        }
                    }
                }
            }
            continue;
        }
        if kw.eq_ignore_ascii_case("TITLE") {
            if let Some(val) = clean_tag_text(&unquote(rest)) {
                if let Some(t) = active.as_mut() {
                    t.title = val;
                } else if drafts.is_empty() {
                    album_title = Some(val);
                }
            }
            continue;
        }
        if kw.eq_ignore_ascii_case("PERFORMER") {
            if let Some(val) = clean_tag_text(&unquote(rest)) {
                if let Some(t) = active.as_mut() {
                    t.artist = Some(val);
                } else if drafts.is_empty() {
                    album_performer = Some(val);
                }
            }
            continue;
        }
        if kw.eq_ignore_ascii_case("INDEX") {
            let mut toks = rest.split_whitespace();
            if let (Some(idx_no), Some(ts)) = (toks.next(), toks.next()) {
                if idx_no == "01" || idx_no == "1" {
                    if let (Some(t), Some(ticks)) = (active.as_mut(), parse_cue_time_to_ticks(ts)) {
                        t.start_ticks = Some(ticks);
                    }
                }
            }
        }
    }

    if let Some(prev) = active.take() {
        drafts.push(prev);
    }

    let mut numbers = HashSet::new();
    let mut last_starts = HashMap::new();
    let valid: Vec<DraftTrack> = drafts
        .into_iter()
        .filter(|d| {
            let Some(start) = d.start_ticks else { return false };
            if d.file_ref.is_empty() || start > (1u64 << 53) - 1 {
                return false;
            }
            let key = d.file_ref.to_ascii_lowercase();
            if last_starts.get(&key).is_some_and(|&prev| start <= prev) || !numbers.insert(d.track_no) {
                return false;
            }
            last_starts.insert(key, start);
            true
        })
        .collect();

    let mut tracks = Vec::with_capacity(valid.len());
    for i in 0..valid.len() {
        let cur = &valid[i];
        let start = cur.start_ticks.unwrap_or(0);
        let end_ticks = valid.get(i + 1).and_then(|next| {
            let same_file = next.file_ref.eq_ignore_ascii_case(&cur.file_ref);
            let next_start = next.start_ticks.unwrap_or(0);
            (same_file && next_start > start).then_some(next_start)
        });
        tracks.push(ParsedCueTrack {
            track_no: cur.track_no,
            title: cur.title.clone(),
            artist: cur.artist.clone().or_else(|| album_performer.clone()),
            file_ref: cur.file_ref.clone(),
            start_ticks: start,
            end_ticks,
            timebase_den: 75,
            rg_track_gain: cur.rg_track_gain,
            rg_track_peak: cur.rg_track_peak,
        });
    }

    ParsedCueSheet {
        album_title,
        album_performer,
        year,
        tracks,
    }
}

pub(super) fn rel_dir_key(rel_path: &str) -> String {
    let norm = rel_path.replace('\\', "/");
    match norm.rsplit_once('/') {
        Some((parent, _)) => parent.to_owned(),
        None => String::new(),
    }
}

/// Resolves a `.cue` `FILE` reference against live audio assets in the same directory.
/// Falls back to case-insensitive stem match so `FILE "Album.wav" WAVE` resolves `Album.flac`.
pub(super) fn resolve_cue_file_ref(
    file_ref: &str,
    dir_audio_assets: &[(i64, String)],
) -> Option<i64> {
    let ref_name = Path::new(file_ref)
        .file_name()
        .and_then(|s| s.to_str())?;
    for (asset_id, rel_path) in dir_audio_assets {
        let fname = Path::new(rel_path)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        if fname.eq_ignore_ascii_case(ref_name) {
            return Some(*asset_id);
        }
    }
    let ref_stem = Path::new(ref_name)
        .file_stem()
        .and_then(|s| s.to_str())?;
    let mut stem_matches = dir_audio_assets.iter().filter(|(_, rel_path)| {
        Path::new(rel_path)
            .file_stem()
            .and_then(|s| s.to_str())
            .is_some_and(|st| st.eq_ignore_ascii_case(ref_stem))
    });
    let first = stem_matches.next()?;
    stem_matches.next().is_none().then_some(first.0)
}
