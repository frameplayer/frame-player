//! The networks of the one pack the player offers, AnimeJaNai, and which of them a picture is given to.
//!
//! The pack is not part of the player and never will be: its licence forbids commercial use, which the
//! player's own (GPL) cannot pass on (docs/ROADMAP.md, 42). A viewer who wants it downloads it from its
//! author, and the player checks what arrived against the sums below.

use std::borrow::Cow;
use std::path::{Path, PathBuf};

use sha2::Digest;

/// Where the author publishes the files, at the commit whose files the sums are of.
pub const FROM: &str = "https://raw.githubusercontent.com/the-database/mpv-AnimeJaNai/602438999ebde8e10ae1364881678bd4980957d4/BuildMpvUpscale2xAnimeJaNai/mpv-upscale-2x_animejanai/animejanai/onnx/";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Model {
    /// For HD: the better one.
    Balanced,
    /// For HD: twice as quick, and nearly as good.
    Performance,
    /// For DVD and the like: stronger, for sources whose lines are already blurred.
    Sd,
}

pub struct File {
    pub model: Model,
    pub name: &'static str,
    pub bytes: u64,
    pub sha256: &'static str,
}

pub const FILES: [File; 3] = [
    File { model: Model::Balanced, name: "2x_AnimeJaNai_HD_V3.1_Balanced_SPANF3_b8f64_unshuffle_fp16.onnx", bytes: 1_971_970, sha256: "b308e93c3dda3c4f9f968295b2b7b8d1c0583a711bca53a08d51134d9d1cbd5c" },
    File { model: Model::Performance, name: "2x_AnimeJaNai_HD_V3.1_Performance_SPANF3_b5f48_unshuffle_fp16.onnx", bytes: 740_318, sha256: "7b804d87320f37b7269d6e27796046fbd975e95e2aa1f65d5557f52a36282716" },
    File { model: Model::Sd, name: "2x_AnimeJaNai_SD_V1beta34_Compact_1x3xHxW_dyn-HW_strong_fp16_op21_dynamo.onnx", bytes: 1_212_903, sha256: "ded46591ddfaeb22b3daaf84ad7b36838335aa3efca66acfa36177ce4ab21eb5" },
];

pub fn sha256_hex(bytes: &[u8]) -> String {
    sha2::Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

/// A file as it is downloaded into the pack's folder.
pub struct Fetch {
    pub name: &'static str,
    pub url: Cow<'static, str>,
    /// Where it begins in a larger file at that address, and its length there, deflated. `None`: it is the
    /// whole of what is there, as it is.
    pub inside: Option<(u64, u64)>,
    pub bytes: u64,
    pub sha256: &'static str,
}

/// What runs the networks on a Windows whose own is too old (Windows 10): Microsoft's, out of their package,
/// of which the rest, 193 MB, is for other machines and for programmers.
pub const DIRECTML: Fetch = Fetch {
    name: "DirectML.dll",
    url: Cow::Borrowed("https://api.nuget.org/v3-flatcontainer/microsoft.ai.directml/1.15.4/microsoft.ai.directml.1.15.4.nupkg"),
    inside: Some((142_873_434, 9_332_741)),
    bytes: 18_527_776,
    sha256: "9c9e6d822561c6c41b90e6994b3e8857cf1d66dbfb1e0c4c799c7c89b4e92da1",
};

impl Fetch {
    /// How much of it comes over the network.
    pub fn sent(&self) -> u64 {
        self.inside.map_or(self.bytes, |(_, n)| n)
    }

    pub fn path(&self, folder: &Path) -> PathBuf {
        folder.join(self.name)
    }

    /// Whether it is there with its size; what was downloaded was checked then.
    pub fn there(&self, folder: &Path) -> bool {
        std::fs::metadata(self.path(folder)).is_ok_and(|m| m.len() == self.bytes)
    }

    /// The file, if it is what was published. A few milliseconds for a network, some tens for DirectML.
    pub fn read(&self, folder: &Path) -> Result<Vec<u8>, String> {
        if !self.there(folder) {
            return Err(format!("{} is not there, or not whole", self.name));
        }
        let bytes = std::fs::read(self.path(folder)).map_err(|e| e.to_string())?;
        if sha256_hex(&bytes) != self.sha256 {
            return Err(format!("{} is not the file that was published", self.name));
        }
        Ok(bytes)
    }
}

pub fn networks() -> impl Iterator<Item = Fetch> {
    FILES.iter().map(|f| Fetch { name: f.name, url: format!("{FROM}{}", f.name).into(), inside: None, bytes: f.bytes, sha256: f.sha256 })
}

/// What this machine needs of the pack.
pub fn fetches() -> Vec<Fetch> {
    #[cfg(windows)]
    let old = crate::windows::support() == crate::windows::Support::Library;
    #[cfg(not(windows))]
    let old = false;
    networks().chain(old.then_some(DIRECTML)).collect()
}

/// What there is to download, in bytes.
pub fn bytes() -> u64 {
    fetches().iter().map(Fetch::sent).sum()
}

impl Model {
    /// How it is named in what the filter reports.
    pub fn key(self) -> &'static str {
        match self {
            Model::Balanced => "balanced",
            Model::Performance => "performance",
            Model::Sd => "sd",
        }
    }

    pub fn file(self) -> &'static File {
        &FILES[self as usize]
    }

    /// The share of a frame's time the first engine alone may take.
    fn alone(self) -> f64 {
        match self {
            // The lighter one is nearly as good, so the heavier is taken only where it costs little.
            Model::Balanced => 0.7,
            _ => 0.85,
        }
    }

    /// Whether the second engine is worth its power.
    fn together(self) -> bool {
        self != Model::Balanced
    }
}

/// The networks for a picture of this size, the best first. Empty: it is not one to enlarge.
pub fn for_size(w: usize, h: usize) -> &'static [Model] {
    if w < 64 || h < 64 || w > 2048 || h > 2048 || w * h > 1920 * 1200 {
        &[]
    } else if w < 1280 && h < 720 {
        &[Model::Sd, Model::Balanced, Model::Performance]
    } else {
        &[Model::Balanced, Model::Performance]
    }
}

/// What the measurements say to do.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Plan {
    /// Not known yet: time this network on this engine.
    Measure(Model, usize),
    /// Enlarge with it, on the first engine or on both.
    Run(Model, bool),
    /// No network keeps up.
    Slow,
}

/// `measured` answers the milliseconds one frame takes on an engine, infinity where it cannot run;
/// `budget` is how long a frame is on the screen.
pub fn plan(models: &[Model], engines: usize, budget: f64, measured: impl Fn(Model, usize) -> Option<f64>) -> Plan {
    for &m in models {
        let Some(first) = measured(m, 0) else { return Plan::Measure(m, 0) };
        if first <= budget * m.alone() {
            return Plan::Run(m, false);
        }
        if engines < 2 || !m.together() {
            continue;
        }
        let Some(second) = measured(m, 1) else { return Plan::Measure(m, 1) };
        // Two engines, each taking the next frame as it comes free.
        if first.is_finite() && 1.0 / (1.0 / first + 1.0 / second) <= budget * 0.85 {
            return Plan::Run(m, true);
        }
    }
    Plan::Slow
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILM: f64 = 1001.0 / 24.0;

    fn with(times: &'static [(Model, f64, f64)]) -> impl Fn(Model, usize) -> Option<f64> {
        move |m, e| times.iter().find(|t| t.0 == m).map(|t| if e == 0 { t.1 } else { t.2 })
    }

    #[test]
    fn a_file_is_where_its_model_says() {
        for f in &FILES {
            assert_eq!(f.model.file().name, f.name);
            assert_eq!(f.sha256.len(), 64);
        }
    }

    #[test]
    fn what_is_downloaded_is_the_networks_and_directml_only_where_it_is_missing() {
        let all = fetches();
        assert!(all[..3].iter().zip(&FILES).all(|(a, f)| a.name == f.name && a.url.ends_with(f.name) && a.sent() == f.bytes));
        assert!(all[3..].iter().all(|a| cfg!(windows) && a.name == "DirectML.dll"));
        assert_eq!(DIRECTML.sent(), 9_332_741);
    }

    #[test]
    fn the_size_picks_the_networks() {
        assert_eq!(for_size(720, 576)[0], Model::Sd);
        assert_eq!(for_size(1024, 576)[0], Model::Sd);
        for (w, h) in [(1280, 720), (960, 720), (1280, 544), (1920, 1080), (1920, 1088)] {
            assert_eq!(for_size(w, h)[0], Model::Balanced, "{w}x{h}");
        }
        assert!(for_size(3840, 2160).is_empty() && for_size(2560, 1440).is_empty() && for_size(32, 32).is_empty());
    }

    #[test]
    fn the_lighter_network_takes_both_engines_when_one_is_not_enough() {
        let m = with(&[(Model::Balanced, 86.0, 90.0), (Model::Performance, 43.0, 46.0)]);
        assert_eq!(plan(for_size(1920, 1080), 2, FILM, &m), Plan::Run(Model::Performance, true));
        assert_eq!(plan(for_size(1920, 1080), 1, FILM, &m), Plan::Slow);
        // Twice the speed, or a film of 60 frames.
        assert_eq!(plan(for_size(1920, 1080), 2, FILM / 2.0, &m), Plan::Slow);
    }

    #[test]
    fn a_quick_machine_gets_the_better_network_alone() {
        assert_eq!(plan(for_size(1920, 1080), 1, FILM, with(&[(Model::Balanced, 14.0, 0.0)])), Plan::Run(Model::Balanced, false));
    }

    #[test]
    fn nothing_is_timed_that_the_choice_does_not_need() {
        assert_eq!(plan(for_size(1280, 720), 2, FILM, |_, _| None), Plan::Measure(Model::Balanced, 0));
        assert_eq!(plan(for_size(1280, 720), 2, FILM, |m, _| (m == Model::Balanced).then_some(38.0)), Plan::Measure(Model::Performance, 0));
        assert_eq!(plan(for_size(720, 480), 2, FILM, |_, e| (e == 0).then_some(51.0)), Plan::Measure(Model::Sd, 1));
    }

    #[test]
    fn an_engine_that_cannot_run_a_network_is_done_without() {
        let m = with(&[(Model::Balanced, f64::INFINITY, 0.0), (Model::Performance, 20.0, f64::INFINITY)]);
        assert_eq!(plan(for_size(1280, 720), 2, FILM, &m), Plan::Run(Model::Performance, false));
        let none = with(&[(Model::Balanced, f64::INFINITY, 0.0), (Model::Performance, f64::INFINITY, 9.0)]);
        assert_eq!(plan(for_size(1280, 720), 2, FILM, &none), Plan::Slow);
    }

    #[test]
    fn a_file_is_read_only_as_it_was_published() {
        let dir = std::env::temp_dir().join(format!("fp-neural-pack-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let good = b"a network";
        let file = Fetch { name: "a.onnx", url: "".into(), inside: None, bytes: good.len() as u64, sha256: Box::leak(sha256_hex(good).into_boxed_str()) };
        assert!(file.read(&dir).is_err());
        std::fs::write(dir.join(file.name), good).unwrap();
        assert_eq!(file.read(&dir).unwrap(), good);
        // As long as it was, and another.
        std::fs::write(dir.join(file.name), b"b network").unwrap();
        assert!(file.there(&dir) && file.read(&dir).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
