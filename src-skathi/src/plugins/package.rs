//! A plugin package as it arrives and as it is kept: a `.fpplugin` file (a zip) or a folder, read
//! into memory, cut to the files the player knows, and written to the plugins folder.
//!
//! Only three kinds of file are read: `plugin.json`, the script it names, and `locales/<lang>.json`.
//! Anything else in a package is left where it is and never copied, so what is installed is exactly
//! what the player reads and what the hash covers. Every read has a ceiling: a package is somebody
//! else's file, and a zip can claim one size and unpack to another.
use std::collections::BTreeMap;
use std::io::Read;
use std::path::Path;

use super::manifest::{valid_language, Manifest};

pub const MANIFEST_FILE: &str = "plugin.json";
const LOCALES_DIR: &str = "locales";

const MAX_MANIFEST: u64 = 64 * 1024;
const MAX_SCRIPT: u64 = 4 * 1024 * 1024;
const MAX_LOCALE: u64 = 256 * 1024;
const MAX_LOCALES: usize = 32;
const MAX_ARCHIVE: u64 = 16 * 1024 * 1024;
const MAX_ENTRIES: usize = 512;
const MAX_LOCALE_KEYS: usize = 2000;
const MAX_LOCALE_TEXT: usize = 2000;

/// The files of a package the player reads, by their path in it (`/` between the parts).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Package {
    pub manifest: Manifest,
    pub files: BTreeMap<String, Vec<u8>>,
}

/// A locale file: one flat table of texts.
pub type Texts = BTreeMap<String, String>;

fn parse_texts(bytes: &[u8], name: &str) -> Result<Texts, String> {
    let texts: Texts = serde_json::from_slice(bytes).map_err(|e| format!("{name}: {e}"))?;
    if texts.len() > MAX_LOCALE_KEYS {
        return Err(format!("{name}: more than {MAX_LOCALE_KEYS} texts"));
    }
    if let Some((key, _)) = texts.iter().find(|(k, v)| k.len() > 100 || v.chars().count() > MAX_LOCALE_TEXT) {
        return Err(format!("{name}: \"{key}\" is too long"));
    }
    Ok(texts)
}

/// `locales/<lang>.json` → `<lang>`, for a name the player reads.
fn locale_of(path: &str) -> Option<&str> {
    let lang = path.strip_prefix(LOCALES_DIR)?.strip_prefix('/')?.strip_suffix(".json")?;
    valid_language(lang).then_some(lang)
}

fn read_capped(mut from: impl Read, limit: u64, name: &str) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    from.by_ref().take(limit + 1).read_to_end(&mut bytes).map_err(|e| format!("{name}: {e}"))?;
    if bytes.len() as u64 > limit {
        return Err(format!("{name} is larger than {} KiB", limit / 1024));
    }
    Ok(bytes)
}

impl Package {
    /// Builds a package from what a source can hand over: `read(path, limit)` answers a file's
    /// bytes or `None` where there is none, and `locales` lists the languages it has files for.
    fn assemble(mut read: impl FnMut(&str, u64) -> Result<Option<Vec<u8>>, String>, locales: Vec<String>) -> Result<Package, String> {
        let manifest_bytes = read(MANIFEST_FILE, MAX_MANIFEST)?.ok_or("no plugin.json in the package")?;
        let manifest = Manifest::parse(&manifest_bytes)?;
        let script = read(&manifest.main, MAX_SCRIPT)?.ok_or_else(|| format!("no {} in the package", manifest.main))?;
        if std::str::from_utf8(&script).is_err() {
            return Err(format!("{} is not UTF-8 text", manifest.main));
        }
        if locales.len() > MAX_LOCALES {
            return Err(format!("more than {MAX_LOCALES} languages"));
        }
        let mut files = BTreeMap::new();
        for lang in locales {
            let path = format!("{LOCALES_DIR}/{lang}.json");
            if let Some(bytes) = read(&path, MAX_LOCALE)? {
                parse_texts(&bytes, &path)?;
                files.insert(path, bytes);
            }
        }
        files.insert(manifest.main.clone(), script);
        files.insert(MANIFEST_FILE.to_string(), manifest_bytes);
        Ok(Package { manifest, files })
    }

    /// A package from a `.fpplugin` file or a folder.
    pub fn read(path: &Path) -> Result<Package, String> {
        let meta = std::fs::metadata(path).map_err(|e| format!("{}: {e}", path.display()))?;
        if meta.is_dir() {
            return Self::read_dir(path);
        }
        if meta.len() > MAX_ARCHIVE {
            return Err(format!("the package is larger than {} MiB", MAX_ARCHIVE / 1024 / 1024));
        }
        let bytes = std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
        Self::read_zip(&bytes)
    }

    /// A package from a folder: the installed form, and a plugin being written.
    pub fn read_dir(dir: &Path) -> Result<Package, String> {
        let mut locales = Vec::new();
        if let Ok(entries) = std::fs::read_dir(dir.join(LOCALES_DIR)) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if let Some(lang) = locale_of(&format!("{LOCALES_DIR}/{name}")) {
                    locales.push(lang.to_string());
                }
            }
        }
        locales.sort();
        Self::assemble(
            |path, limit| {
                // Every path asked for is a checked name or `locales/<checked language>.json`.
                let file = dir.join(path);
                match std::fs::symlink_metadata(&file) {
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
                    Err(e) => Err(format!("{path}: {e}")),
                    // A link could name any file of the machine as the plugin's script.
                    Ok(meta) if !meta.is_file() => Err(format!("{path} is not a plain file")),
                    Ok(_) => read_capped(std::fs::File::open(&file).map_err(|e| format!("{path}: {e}"))?, limit, path).map(Some),
                }
            },
            locales,
        )
    }

    /// A package from a `.fpplugin` file's bytes. Its files are at the archive's root, or all under
    /// one folder (what zipping a folder from a file manager makes).
    pub fn read_zip(bytes: &[u8]) -> Result<Package, String> {
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| format!("not a plugin package: {e}"))?;
        if zip.len() > MAX_ENTRIES {
            return Err(format!("the package has more than {MAX_ENTRIES} files"));
        }
        let names: Vec<String> = zip.file_names().map(str::to_string).collect();
        let root = if names.iter().any(|n| n == MANIFEST_FILE) {
            String::new()
        } else {
            let mut under: Vec<&str> = names.iter().filter_map(|n| n.strip_suffix(&format!("/{MANIFEST_FILE}"))).filter(|p| !p.contains('/')).collect();
            under.dedup();
            match under.as_slice() {
                [one] => format!("{one}/"),
                _ => return Err("no plugin.json in the package".into()),
            }
        };
        let mut locales: Vec<String> = names.iter().filter_map(|n| n.strip_prefix(&root)).filter_map(locale_of).map(str::to_string).collect();
        locales.sort();
        locales.dedup();
        Self::assemble(
            |path, limit| {
                let name = format!("{root}{path}");
                let entry = match zip.by_name(&name) {
                    Ok(entry) => entry,
                    Err(zip::result::ZipError::FileNotFound) => return Ok(None),
                    Err(e) => return Err(format!("{path}: {e}")),
                };
                if !entry.is_file() {
                    return Err(format!("{path} is not a plain file"));
                }
                read_capped(entry, limit, path).map(Some)
            },
            locales,
        )
    }

    /// What the viewer approved when they approved this package: SHA-256 over every file's name,
    /// length and bytes, in name order. A change to any of them is another plugin as far as consent goes.
    pub fn hash(&self) -> String {
        let mut ctx = ring::digest::Context::new(&ring::digest::SHA256);
        for (name, bytes) in &self.files {
            ctx.update(name.as_bytes());
            ctx.update(&[0]);
            ctx.update(&(bytes.len() as u64).to_le_bytes());
            ctx.update(bytes);
        }
        ctx.finish().as_ref().iter().map(|b| format!("{b:02x}")).collect()
    }

    pub fn script(&self) -> &str {
        // Checked as UTF-8 in `assemble`.
        std::str::from_utf8(&self.files[&self.manifest.main]).unwrap_or("")
    }

    /// The texts of every language the package has, by language.
    pub fn locales(&self) -> BTreeMap<String, Texts> {
        self.files
            .iter()
            .filter_map(|(path, bytes)| Some((locale_of(path)?.to_string(), parse_texts(bytes, path).ok()?)))
            .collect()
    }

    /// Writes the package as the folder `dir`, replacing what is there. Written beside it first and
    /// moved into place, so a failure half way leaves the old plugin, not half of the new one.
    pub fn write_to(&self, dir: &Path) -> Result<(), String> {
        let parent = dir.parent().ok_or("no plugins folder")?;
        let err = |e: std::io::Error| format!("writing the plugin: {e}");
        std::fs::create_dir_all(parent).map_err(err)?;
        let staging = parent.join(format!(".incoming-{}-{}", self.manifest.id, std::process::id()));
        let _ = std::fs::remove_dir_all(&staging);
        let written = (|| {
            for (name, bytes) in &self.files {
                let file = staging.join(name);
                std::fs::create_dir_all(file.parent().unwrap_or(&staging))?;
                std::fs::write(file, bytes)?;
            }
            if dir.exists() {
                std::fs::remove_dir_all(dir)?;
            }
            std::fs::rename(&staging, dir)
        })();
        if written.is_err() {
            let _ = std::fs::remove_dir_all(&staging);
        }
        written.map_err(err)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::Write;

    pub(crate) const MANIFEST: &str = r#"{"manifest":1,"id":"org.example.shelf","name":"Shelf","version":"1.0.0","api":1,"main":"main.js","hosts":["api.example.com"],"userHosts":true}"#;

    pub(crate) fn zip_of(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut out = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for (name, bytes) in files {
            out.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            out.write_all(bytes).unwrap();
        }
        out.finish().unwrap().into_inner()
    }

    pub(crate) fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("fp-plugins-{tag}-{}-{:x}", std::process::id(), rand::random::<u32>()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_package_is_its_manifest_its_script_and_its_locales_and_nothing_else() {
        let zip = zip_of(&[
            ("plugin.json", MANIFEST.as_bytes()),
            ("main.js", b"fp.register({})"),
            ("locales/en.json", br#"{"manifest.name":"Shelf"}"#),
            ("locales/ru.json", br#"{"manifest.name":"Polka"}"#),
            ("locales/notes.txt", b"x"),
            ("README.md", b"hello"),
            ("extra.js", b"alert(1)"),
        ]);
        let package = Package::read_zip(&zip).unwrap();
        assert_eq!(package.files.keys().map(String::as_str).collect::<Vec<_>>(), ["locales/en.json", "locales/ru.json", "main.js", "plugin.json"]);
        assert_eq!(package.script(), "fp.register({})");
        assert_eq!(package.locales()["en"]["manifest.name"], "Shelf");
    }

    #[test]
    fn a_zipped_folder_reads_as_the_folder() {
        let flat = Package::read_zip(&zip_of(&[("plugin.json", MANIFEST.as_bytes()), ("main.js", b"1")])).unwrap();
        let nested = Package::read_zip(&zip_of(&[("shelf/plugin.json", MANIFEST.as_bytes()), ("shelf/main.js", b"1")])).unwrap();
        assert_eq!(flat, nested);
        assert_eq!(flat.hash(), nested.hash());
    }

    #[test]
    fn a_package_without_its_parts_is_refused() {
        assert!(Package::read_zip(b"not a zip").is_err());
        assert!(Package::read_zip(&zip_of(&[("main.js", b"1")])).unwrap_err().contains("plugin.json"));
        assert!(Package::read_zip(&zip_of(&[("plugin.json", MANIFEST.as_bytes())])).unwrap_err().contains("main.js"));
        assert!(Package::read_zip(&zip_of(&[("a/plugin.json", MANIFEST.as_bytes()), ("b/plugin.json", MANIFEST.as_bytes())])).is_err());
        assert!(Package::read_zip(&zip_of(&[("plugin.json", MANIFEST.as_bytes()), ("main.js", &[0xff, 0xfe])])).unwrap_err().contains("UTF-8"));
        let bad_locale = zip_of(&[("plugin.json", MANIFEST.as_bytes()), ("main.js", b"1"), ("locales/en.json", b"[1]")]);
        assert!(Package::read_zip(&bad_locale).is_err());
    }

    #[test]
    fn a_file_over_its_ceiling_is_refused() {
        let big = vec![b' '; (MAX_SCRIPT + 1) as usize];
        let err = Package::read_zip(&zip_of(&[("plugin.json", MANIFEST.as_bytes()), ("main.js", &big)])).unwrap_err();
        assert!(err.contains("larger"), "{err}");
    }

    #[test]
    fn the_hash_follows_every_byte_and_every_name() {
        let base = Package::read_zip(&zip_of(&[("plugin.json", MANIFEST.as_bytes()), ("main.js", b"1")])).unwrap();
        let script = Package::read_zip(&zip_of(&[("plugin.json", MANIFEST.as_bytes()), ("main.js", b"2")])).unwrap();
        let locale = Package::read_zip(&zip_of(&[("plugin.json", MANIFEST.as_bytes()), ("main.js", b"1"), ("locales/en.json", b"{}")])).unwrap();
        assert_eq!(base.hash().len(), 64);
        assert_ne!(base.hash(), script.hash());
        assert_ne!(base.hash(), locale.hash());
    }

    #[test]
    fn a_written_package_reads_back_the_same_and_replaces_the_one_before() {
        let root = temp_dir("write");
        let dir = root.join("org.example.shelf");
        let first = Package::read_zip(&zip_of(&[("plugin.json", MANIFEST.as_bytes()), ("main.js", b"1"), ("locales/en.json", b"{}")])).unwrap();
        first.write_to(&dir).unwrap();
        assert_eq!(Package::read_dir(&dir).unwrap(), first);
        let second = Package::read_zip(&zip_of(&[("plugin.json", MANIFEST.as_bytes()), ("main.js", b"2")])).unwrap();
        second.write_to(&dir).unwrap();
        assert_eq!(Package::read_dir(&dir).unwrap(), second);
        assert!(!dir.join("locales").exists());
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 1);
        let _ = std::fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_is_not_a_script() {
        let root = temp_dir("link");
        std::fs::write(root.join("plugin.json"), MANIFEST).unwrap();
        std::fs::write(root.join("secret.txt"), "private").unwrap();
        std::os::unix::fs::symlink(root.join("secret.txt"), root.join("main.js")).unwrap();
        assert!(Package::read_dir(&root).unwrap_err().contains("plain file"));
        let _ = std::fs::remove_dir_all(root);
    }
}
