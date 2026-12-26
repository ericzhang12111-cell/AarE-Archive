//! Legacy text decoding for `.lrc` sidecars and `.cue` sheets.
//! Supports UTF-8 (with/without BOM), UTF-16 LE/BE, GB18030/GBK, and Shift-JIS.

#[cfg(windows)]
mod win_cp {
    const CP_SHIFT_JIS: u32 = 932;
    const CP_GBK: u32 = 936;
    const CP_GB18030: u32 = 54936;
    const CP_WINDOWS_1252: u32 = 1252;
    const MB_ERR_INVALID_CHARS: u32 = 0x0000_0008;

    #[link(name = "kernel32")]
    extern "system" {
        fn MultiByteToWideChar(
            code_page: u32,
            dw_flags: u32,
            lp_multi_byte_str: *const u8,
            cb_multi_byte: i32,
            lp_wide_char_str: *mut u16,
            cch_wide_char: i32,
        ) -> i32;
    }

    pub fn try_decode_cp(bytes: &[u8], code_page: u32, strict: bool) -> Option<String> {
        if bytes.is_empty() {
            return Some(String::new());
        }
        let Ok(len) = i32::try_from(bytes.len()) else {
            return None;
        };
        // Note: Windows docs note MB_ERR_INVALID_CHARS works on CP 54936/936/932;
        // fallback gracefully if a system rejects the flag on a specific CP.
        let flags = if strict { MB_ERR_INVALID_CHARS } else { 0 };
        let needed = unsafe { MultiByteToWideChar(code_page, flags, bytes.as_ptr(), len, std::ptr::null_mut(), 0) };
        if needed <= 0 {
            return None;
        }
        let mut wide = vec![0u16; needed as usize];
        let written = unsafe {
            MultiByteToWideChar(
                code_page,
                flags,
                bytes.as_ptr(),
                len,
                wide.as_mut_ptr(),
                needed,
            )
        };
        if written <= 0 {
            return None;
        }
        wide.truncate(written as usize);
        if strict {
            String::from_utf16(&wide).ok()
        } else {
            Some(String::from_utf16_lossy(&wide))
        }
    }

    fn count_gb2312_pairs(bytes: &[u8]) -> i32 {
        let mut count = 0i32;
        let mut i = 0usize;
        while i < bytes.len() {
            let b = bytes[i];
            if b < 0x80 {
                i += 1;
                continue;
            }
            if i + 1 < bytes.len() {
                let b2 = bytes[i + 1];
                if (0xA1..=0xF7).contains(&b) && (0xA1..=0xFE).contains(&b2) {
                    count += 1;
                }
                i += 2;
            } else {
                break;
            }
        }
        count
    }

    fn score_shift_jis(text: &str) -> i32 {
        let mut score = 0i32;
        for ch in text.chars() {
            let cp = ch as u32;
            if (0x3040..=0x309F).contains(&cp) || (0x30A0..=0x30FF).contains(&cp) {
                score += 6;
            } else if matches!(ch, '「' | '」' | '『' | '』' | '・' | 'ー' | '、' | '。') {
                score += 2;
            } else if (0x4E00..=0x9FFF).contains(&cp) {
                score += 1;
            } else if (0xFF61..=0xFF9F).contains(&cp) {
                score -= 2;
            } else if ch == '\u{FFFD}'
                || (cp < 0x20 && !matches!(ch, '\n' | '\r' | '\t'))
                || (0x0400..=0x04FF).contains(&cp)
                || (0x0370..=0x03FF).contains(&cp)
                || (0x2500..=0x257F).contains(&cp)
            {
                score -= 4;
            }
        }
        score
    }

    fn score_gbk(text: &str, bytes: &[u8]) -> i32 {
        let mut score = count_gb2312_pairs(bytes) * 2;
        for ch in text.chars() {
            let cp = ch as u32;
            if (0x4E00..=0x9FFF).contains(&cp) {
                score += 2;
            } else if matches!(
                ch,
                '，' | '。' | '！' | '？' | '；' | '：' | '“' | '”' | '（' | '）' | '《' | '》' | '【' | '】' | '—' | '…'
            ) {
                score += 3;
            } else if ch == '\u{FFFD}'
                || (cp < 0x20 && !matches!(ch, '\n' | '\r' | '\t'))
                || (0x0400..=0x04FF).contains(&cp)
                || (0x0370..=0x03FF).contains(&cp)
                || (0x2500..=0x257F).contains(&cp)
                || (0xFF61..=0xFF9F).contains(&cp)
            {
                score -= 4;
            }
        }
        score
    }

    pub fn decode_legacy(bytes: &[u8]) -> String {
        let gbk_strict = try_decode_cp(bytes, CP_GB18030, true)
            .or_else(|| try_decode_cp(bytes, CP_GBK, true));
        let sjis_strict = try_decode_cp(bytes, CP_SHIFT_JIS, true);

        match (gbk_strict, sjis_strict) {
            (Some(gbk), Some(sjis)) => {
                if score_shift_jis(&sjis) > score_gbk(&gbk, bytes) {
                    sjis
                } else {
                    gbk
                }
            }
            (Some(gbk), None) => gbk,
            (None, Some(sjis)) => sjis,
            (None, None) => try_decode_cp(bytes, CP_GB18030, false)
                .or_else(|| try_decode_cp(bytes, CP_WINDOWS_1252, false))
                .unwrap_or_else(|| String::from_utf8_lossy(bytes).into_owned()),
        }
    }
}

pub fn decode_text_bytes(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(rest).into_owned();
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        let u16s: Vec<u16> = rest
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&u16s);
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        let u16s: Vec<u16> = rest
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&u16s);
    }
    if let Ok(utf8) = std::str::from_utf8(bytes) {
        return utf8.to_owned();
    }

    #[cfg(windows)]
    {
        win_cp::decode_legacy(bytes)
    }
    #[cfg(not(windows))]
    {
        String::from_utf8_lossy(bytes).into_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::decode_text_bytes;

    #[test]
    fn decodes_utf8_utf16_gbk_and_shift_jis() {
        let utf8_bom = [0xEF, 0xBB, 0xBF, b'A', b'B'];
        assert_eq!(decode_text_bytes(&utf8_bom), "AB");

        let utf16_le = [0xFF, 0xFE, 0x41, 0x00, 0x42, 0x00];
        assert_eq!(decode_text_bytes(&utf16_le), "AB");

        let utf16_be = [0xFE, 0xFF, 0x00, 0x58, 0x00, 0x59];
        assert_eq!(decode_text_bytes(&utf16_be), "XY");

        #[cfg(windows)]
        {
            // GBK: "周杰伦"
            let gbk = [0xD6, 0xDC, 0xBD, 0xDC, 0xC2, 0xD7];
            assert_eq!(decode_text_bytes(&gbk), "周杰伦");

            // Shift-JIS: "夜明けの歌"
            let sjis = [0x96, 0xE9, 0x96, 0xBE, 0x82, 0xAF, 0x82, 0xCC, 0x89, 0xCC];
            assert_eq!(decode_text_bytes(&sjis), "夜明けの歌");
        }
    }
}
