//! What an mpv made after an unload is told, so that it is the one the viewer had.
//!
//! Between two films everything a viewer or the page chose on a running mpv is an option that differs from the
//! value that mpv started with: the volume, the filters, the shaders, the subtitles' look. Those that differ
//! are kept and written to the next mpv; no list of names is maintained here, so a setting added to the page
//! later is carried too. What belongs to the host or to one handle is named by the caller.
use std::collections::HashMap;

/// The options of `now` that differ from `start` and are not `skip`ped, in name order.
pub fn changed(start: &HashMap<String, String>, now: &HashMap<String, String>, skip: &[&str]) -> Vec<(String, String)> {
    let mut kept: Vec<_> = now
        .iter()
        .filter(|(name, value)| !skip.contains(&name.as_str()) && start.get(*name).is_some_and(|was| was != *value))
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect();
    kept.sort();
    kept
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(v: &[(&str, &str)]) -> HashMap<String, String> {
        v.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
    }

    #[test]
    fn keeps_what_changed_and_nothing_else() {
        let start = map(&[("volume", "100"), ("af", ""), ("speed", "1"), ("sub-scale", "1")]);
        let now = map(&[("volume", "40"), ("af", "@fpnorm:lavfi=[dynaudnorm]"), ("speed", "1"), ("sub-scale", "1.2")]);
        let kept = changed(&start, &now, &[]);
        assert_eq!(kept.iter().map(|(n, _)| n.as_str()).collect::<Vec<_>>(), ["af", "sub-scale", "volume"]);
    }

    #[test]
    fn an_option_cleared_by_the_viewer_is_cleared_again() {
        let kept = changed(&map(&[("glsl-shaders", "a.glsl")]), &map(&[("glsl-shaders", "")]), &[]);
        assert_eq!(kept, [("glsl-shaders".to_string(), String::new())]);
    }

    #[test]
    fn the_hosts_own_stay_the_hosts() {
        let start = map(&[("target-peak", "203"), ("mute", "no")]);
        let now = map(&[("target-peak", "1600"), ("mute", "yes")]);
        assert_eq!(changed(&start, &now, &["target-peak"]), [("mute".to_string(), "yes".to_string())]);
    }

    #[test]
    fn an_option_the_start_could_not_read_is_not_written() {
        assert!(changed(&map(&[]), &map(&[("x", "1")]), &[]).is_empty());
    }
}
