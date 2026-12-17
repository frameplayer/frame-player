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

/// What one mpv leaves to the next: the options `changed` kept, and what that mpv had started with.
#[derive(Default)]
pub struct Carried {
    pub options: Vec<(String, String)>,
    pub start: HashMap<String, String>,
}

impl Carried {
    /// Those to write to an mpv that started with `start`. One it was started with another value of than the last
    /// is left out: somebody said so since (a new line of mpv.conf, a volume saved meanwhile), and that is later.
    pub fn for_start(&self, start: &HashMap<String, String>) -> Vec<(String, String)> {
        self.options.iter().filter(|(name, _)| self.start.get(name) == start.get(name)).cloned().collect()
    }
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
    fn a_line_changed_in_mpv_conf_since_wins_over_what_was_carried() {
        let carried = Carried {
            options: vec![("gamma-factor".into(), "1.12".into()), ("speed".into(), "1.5".into())],
            start: map(&[("gamma-factor", "1"), ("speed", "1")]),
        };
        assert_eq!(carried.for_start(&map(&[("gamma-factor", "1.5"), ("speed", "1")])), [("speed".to_string(), "1.5".to_string())]);
        assert_eq!(carried.for_start(&carried.start).len(), 2);
    }

    #[test]
    fn an_option_the_start_could_not_read_is_not_written() {
        assert!(changed(&map(&[]), &map(&[("x", "1")]), &[]).is_empty());
    }
}
