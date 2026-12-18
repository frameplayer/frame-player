//! A plugin's coloured icon: a small square PNG, inside `plugin.json` as a data URL
//! (`Manifest::icon`) and beside the catalog's index as a file. One rule for both, and the same one in
//! the kit and the catalog's tools.
//!
//! The picture is walked, not decoded: this holds it to a shape and a size before any decoder sees it.
use base64::{engine::general_purpose::STANDARD, Engine};

/// At most this much PNG, so that as base64 it fits a `plugin.json` with the rest of the manifest.
pub const MAX_ICON: usize = 32 * 1024;
const MIN_SIDE: u32 = 64;
const MAX_SIDE: u32 = 512;
const SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
/// How an icon is written in `plugin.json`, before its base64.
const DATA_URL: &str = "data:image/png;base64,";

/// The PNG of a manifest's `icon`, held to [`check_png`].
pub fn png_of(icon: &str) -> Result<Vec<u8>, String> {
    let data = icon.strip_prefix(DATA_URL).ok_or("the icon must be a PNG inside plugin.json, as fp-plugin writes it there")?;
    // Before the decoding, which would hold all of a longer one.
    if data.len() > MAX_ICON.div_ceil(3) * 4 {
        return Err(too_large());
    }
    let png = STANDARD.decode(data).map_err(|e| format!("the icon is not base64: {e}"))?;
    check_png(&png)?;
    Ok(png)
}

fn too_large() -> String {
    format!("the icon is larger than {} KiB", MAX_ICON / 1024)
}

/// A square PNG of 64 to 512 pixels, whole to its last chunk, with nothing after it and not animated:
/// a picture that moves on the consent sheet would draw the eye from the question.
pub fn check_png(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() > MAX_ICON {
        return Err(too_large());
    }
    let mut rest = bytes.strip_prefix(SIGNATURE).ok_or("the icon is not a PNG")?;
    let mut first = true;
    let mut drawn = false;
    loop {
        let (kind, data, after) = chunk(rest).ok_or("the icon is a damaged PNG")?;
        if first {
            if kind != b"IHDR" || data.len() != 13 {
                return Err("the icon is a damaged PNG".into());
            }
            let side = |at: usize| u32::from_be_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]);
            let (width, height) = (side(0), side(4));
            if width != height || !(MIN_SIDE..=MAX_SIDE).contains(&width) {
                return Err(format!("the icon must be a square of {MIN_SIDE} to {MAX_SIDE} pixels, and is {width} by {height}"));
            }
            first = false;
        }
        drawn |= kind == b"IDAT" && !data.is_empty();
        match kind {
            b"acTL" => return Err("the icon must not be animated".into()),
            b"IEND" if !data.is_empty() || !after.is_empty() => return Err("the icon has something after its picture".into()),
            b"IEND" if !drawn => return Err("the icon has no picture in it".into()),
            b"IEND" => return Ok(()),
            _ => rest = after,
        }
    }
}

/// The chunk `bytes` begin with: its kind, its data, and what follows its checksum. None where it does
/// not end inside them.
fn chunk(bytes: &[u8]) -> Option<(&[u8], &[u8], &[u8])> {
    let (length, rest) = bytes.split_at_checked(4)?;
    let length = u32::from_be_bytes(length.try_into().ok()?) as usize;
    let (kind, rest) = rest.split_at_checked(4)?;
    let (data, rest) = rest.split_at_checked(length)?;
    Some((kind, data, rest.split_at_checked(4)?.1))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    fn part(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
        [&(data.len() as u32).to_be_bytes()[..], kind, data, &[0; 4]].concat()
    }

    fn header(width: u32, height: u32) -> Vec<u8> {
        part(b"IHDR", &[&width.to_be_bytes()[..], &height.to_be_bytes(), &[8, 6, 0, 0, 0]].concat())
    }

    fn file(parts: &[Vec<u8>]) -> Vec<u8> {
        [SIGNATURE, &parts.concat()].concat()
    }

    /// A PNG by its chunks (nothing in it could be drawn).
    pub(crate) fn png(width: u32, height: u32) -> Vec<u8> {
        file(&[header(width, height), part(b"IDAT", b"pixels"), part(b"IEND", b"")])
    }

    pub(crate) fn data_url(png: &[u8]) -> String {
        format!("{DATA_URL}{}", STANDARD.encode(png))
    }

    #[test]
    fn an_icon_is_a_square_png_of_a_size() {
        for side in [64, 128, 512] {
            assert_eq!(check_png(&png(side, side)), Ok(()), "{side}");
        }
        for (width, height) in [(63, 63), (513, 513), (128, 64), (0, 0)] {
            assert!(check_png(&png(width, height)).is_err(), "{width} by {height}");
        }
        assert!(check_png(b"").is_err() && check_png(b"RIFF0000WEBP").is_err() && check_png(SIGNATURE).is_err());
    }

    #[test]
    fn an_icon_is_whole_still_and_has_nothing_after_it() {
        let good = png(64, 64);
        for end in SIGNATURE.len()..good.len() {
            assert!(check_png(&good[..end]).is_err(), "cut at {end}");
        }
        assert!(check_png(&[&good[..], b"x"].concat()).is_err());
        let end = part(b"IEND", b"");
        assert!(check_png(&file(&[part(b"tEXt", b"a"), header(64, 64), end.clone()])).is_err(), "IHDR is first");
        assert!(check_png(&file(&[part(b"IHDR", &[0; 12]), end.clone()])).is_err(), "and of 13 bytes");
        assert!(check_png(&file(&[header(64, 64), part(b"acTL", &[0; 8]), end.clone()])).unwrap_err().contains("animated"));
        for empty in [vec![header(64, 64), end.clone()], vec![header(64, 64), part(b"IDAT", b""), end.clone()]] {
            assert!(check_png(&file(&empty)).unwrap_err().contains("no picture"));
        }
        assert!(check_png(&file(&[header(64, 64), part(b"IDAT", b"pixels"), part(b"IEND", b"x")])).is_err());
        // A length that goes past the file, up to the largest there is.
        let past = [&u32::MAX.to_be_bytes()[..], b"IDAT"].concat();
        assert!(check_png(&file(&[header(64, 64), past, end])).is_err());
    }

    #[test]
    fn an_icon_is_held_to_its_weight() {
        let of = |size: usize| {
            let empty = file(&[header(64, 64), part(b"IDAT", b""), part(b"IEND", b"")]).len();
            file(&[header(64, 64), part(b"IDAT", &vec![0; size - empty]), part(b"IEND", b"")])
        };
        assert_eq!(of(MAX_ICON).len(), MAX_ICON);
        assert!(png_of(&data_url(&of(MAX_ICON))).is_ok());
        assert!(png_of(&data_url(&of(MAX_ICON + 1))).unwrap_err().contains("32 KiB"));
        assert!(png_of(&data_url(&of(MAX_ICON + 100))).unwrap_err().contains("32 KiB"));
    }

    #[test]
    fn an_icon_in_a_manifest_is_a_data_url_and_nothing_else() {
        let good = png(64, 64);
        assert_eq!(png_of(&data_url(&good)).unwrap(), good);
        let url = data_url(&good);
        for bad in ["icon.png".to_string(), "https://example.com/icon.png".into(), url.replace("png", "svg+xml"), url.to_uppercase(), format!("{url}\n"), url.trim_end_matches('=').to_string() + "!", DATA_URL.into()] {
            assert!(png_of(&bad).is_err(), "{bad}");
        }
    }
}
