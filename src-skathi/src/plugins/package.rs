//! A plugin package as it arrives and as it is kept: a `.fpplugin` file (a zip) or a folder, read
//! into memory, cut to the files the player knows, and written to the plugins folder.
//!
//! Only three kinds of file are read: `plugin.json`, `main.js`, and `locales/<lang>.json`.
//! Anything else in a package is left where it is and never copied, so what is installed is exactly
//! what the player reads and what the hash covers. No path of an archive ever becomes a path on disk,
//! and every read has a ceiling: a package is somebody else's file, and a zip can claim one size and
//! unpack to another. An archive that plays with its own list of files (a path out of the package,
//! one name twice, an entry with two names, two names that are one file on this disk) is refused whole:
//! what a reviewer's unzip shows would not be what runs here.
use std::collections::BTreeMap;
use std::io::Read;
use std::path::Path;

use super::disk;
use super::manifest::{valid_language, Manifest, MAIN};

pub const MANIFEST_FILE: &str = "plugin.json";
const LOCALES_DIR: &str = "locales";

const MAX_MANIFEST: u64 = 64 * 1024;
const MAX_SCRIPT: u64 = 4 * 1024 * 1024;
const MAX_LOCALE: u64 = 256 * 1024;
const MAX_LOCALES: usize = 32;
pub const MAX_ARCHIVE: u64 = 16 * 1024 * 1024;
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

/// Every name in an archive's list of files, as it is written there. The reader keeps one entry for
/// a name and says nothing of a second, so the list is walked here as well.
fn entry_names(bytes: &[u8], start: u64) -> Result<Vec<String>, String> {
    const HEADER: usize = 46;
    let broken = || "the package's list of files is broken".to_string();
    let mut at = usize::try_from(start).map_err(|_| broken())?;
    let mut names = Vec::new();
    while let Some(header) = bytes.get(at..at.saturating_add(HEADER)).filter(|h| h.starts_with(b"PK\x01\x02")) {
        let word = |i: usize| usize::from(u16::from_le_bytes([header[i], header[i + 1]]));
        let (name, extra, comment) = (word(28), word(30), word(32));
        let raw = bytes.get(at + HEADER..at + HEADER + name).ok_or_else(broken)?;
        names.push(std::str::from_utf8(raw).map_err(|_| "a file name in the package is not UTF-8".to_string())?.to_string());
        let more = bytes.get(at + HEADER + name..at + HEADER + name + extra).ok_or_else(broken)?;
        if other_name(more).is_some_and(|other| other != raw) {
            return Err(format!("the package has a file with two names: {}", names[names.len() - 1].escape_debug()));
        }
        if names.len() > MAX_ENTRIES {
            return Err(format!("the package has more than {MAX_ENTRIES} files"));
        }
        at += HEADER + name + extra + comment;
    }
    Ok(names)
}

/// The name an entry's extra fields give it in place of its own (Info-ZIP's Unicode Path: a version, a
/// checksum, the name), which the reader goes by.
fn other_name(mut extra: &[u8]) -> Option<&[u8]> {
    while let [a, b, c, d, rest @ ..] = extra {
        let (field, after) = rest.split_at_checked(usize::from(u16::from_le_bytes([*c, *d])))?;
        if u16::from_le_bytes([*a, *b]) == 0x7075 {
            return field.get(5..);
        }
        extra = after;
    }
    None
}

/// No name leads out of the package, and no two are the same file on a disk that ignores case.
fn check_names(names: &[String]) -> Result<(), String> {
    let mut seen = std::collections::HashSet::new();
    for name in names {
        let path = name.strip_suffix('/').unwrap_or(name);
        if path.is_empty() || name.contains(['\\', ':']) || name.chars().any(char::is_control) || path.split('/').any(|part| matches!(part, "" | "." | "..")) {
            return Err(format!("the package has a file with an unsafe name: {}", name.escape_debug()));
        }
        if !seen.insert(path.to_lowercase()) {
            return Err(format!("the package has the file {path} twice"));
        }
    }
    Ok(())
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
    fn assemble(mut read: impl FnMut(&str, u64) -> Result<Option<Vec<u8>>, String>, locales: Vec<String>, dev: bool) -> Result<Package, String> {
        let manifest_bytes = read(MANIFEST_FILE, MAX_MANIFEST)?.ok_or("no plugin.json in the package")?;
        let manifest = Manifest::parse(&manifest_bytes, dev)?;
        let script = read(MAIN, MAX_SCRIPT)?.ok_or_else(|| format!("no {MAIN} in the package"))?;
        if std::str::from_utf8(&script).is_err() {
            return Err(format!("{MAIN} is not UTF-8 text"));
        }
        if locales.len() > MAX_LOCALES {
            return Err(format!("more than {MAX_LOCALES} languages"));
        }
        // `pt-BR` and `pt-br` are one file on a disk that ignores case, and two in the hash.
        if let Some(twice) = locales.iter().enumerate().find(|(i, l)| locales[..*i].iter().any(|o| o.eq_ignore_ascii_case(l))) {
            return Err(format!("the language {} is there twice", twice.1));
        }
        let mut files = BTreeMap::new();
        for lang in locales {
            let path = format!("{LOCALES_DIR}/{lang}.json");
            if let Some(bytes) = read(&path, MAX_LOCALE)? {
                parse_texts(&bytes, &path)?;
                files.insert(path, bytes);
            }
        }
        files.insert(MAIN.to_string(), script);
        files.insert(MANIFEST_FILE.to_string(), manifest_bytes);
        Ok(Package { manifest, files })
    }

    /// A package from a `.fpplugin` file or a folder.
    pub fn read(path: &Path) -> Result<Package, String> {
        let meta = std::fs::metadata(path).map_err(|e| format!("{}: {e}", path.display()))?;
        if meta.is_dir() {
            return Self::read_dir(path, false);
        }
        let file = std::fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
        Self::read_zip(&read_capped(file, MAX_ARCHIVE, "the package")?)
    }

    /// A package from a folder: the installed form, and (`dev`) a plugin being written.
    pub fn read_dir(dir: &Path, dev: bool) -> Result<Package, String> {
        let mut locales = Vec::new();
        let folder = dir.join(LOCALES_DIR);
        if std::fs::symlink_metadata(&folder).is_ok_and(|m| m.is_symlink()) {
            return Err(format!("{LOCALES_DIR} is not a plain folder"));
        }
        // A folder that cannot be read is not one without translations: the package would be approved without them.
        match std::fs::read_dir(folder) {
            Ok(entries) => {
                for entry in entries {
                    let name = entry.map_err(|e| format!("{LOCALES_DIR}: {e}"))?.file_name().to_string_lossy().into_owned();
                    if let Some(lang) = locale_of(&format!("{LOCALES_DIR}/{name}")) {
                        locales.push(lang.to_string());
                    }
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("{LOCALES_DIR}: {e}")),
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
            dev,
        )
    }

    /// A package from a `.fpplugin` file's bytes. Its files are at the archive's root, or all under
    /// one folder (what zipping a folder from a file manager makes).
    pub fn read_zip(bytes: &[u8]) -> Result<Package, String> {
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| format!("not a plugin package: {e}"))?;
        if zip.len() > MAX_ENTRIES {
            return Err(format!("the package has more than {MAX_ENTRIES} files"));
        }
        if zip.offset() != 0 {
            return Err("the package has something in front of its archive".into());
        }
        let names = entry_names(bytes, zip.central_directory_start())?;
        if names.len() < zip.len() {
            return Err("the package's list of files is broken".into());
        }
        check_names(&names)?;
        let root = if names.iter().any(|n| n == MANIFEST_FILE) {
            String::new()
        } else {
            let mut under: Vec<&str> = names.iter().filter_map(|n| n.strip_suffix(&format!("/{MANIFEST_FILE}"))).filter(|p| !p.contains('/')).collect();
            under.sort_unstable();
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
            false,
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
        std::str::from_utf8(&self.files[MAIN]).unwrap_or("")
    }

    /// The texts of every language the package has, by language.
    pub fn locales(&self) -> BTreeMap<String, Texts> {
        self.files
            .iter()
            .filter_map(|(path, bytes)| Some((locale_of(path)?.to_string(), parse_texts(bytes, path).ok()?)))
            .collect()
    }

    /// Writes the package as the folder `dir`, replacing what is there. Written beside it first and
    /// moved into place, the old one (or the word that there was none) set aside whole, never half of either. Which of the two stays
    /// is the caller's to settle (`Store::settle`), after a failure here too.
    pub fn write_to(&self, dir: &Path) -> Result<(), String> {
        let parent = dir.parent().ok_or("no plugins folder")?;
        let err = |e: std::io::Error| format!("writing the plugin: {e}");
        std::fs::create_dir_all(parent).map_err(err)?;
        let staging = parent.join(format!("{}{}-{}", disk::INCOMING, self.manifest.id, std::process::id()));
        let _ = std::fs::remove_dir_all(&staging);
        for (name, bytes) in &self.files {
            let file = staging.join(name);
            std::fs::create_dir_all(file.parent().unwrap_or(&staging)).map_err(err)?;
            std::fs::write(file, bytes).map_err(err)?;
        }
        if disk::set_aside(dir).map_err(err)?.is_none() {
            disk::nothing_aside(dir).map_err(err)?;
        }
        disk::rename(&staging, dir).map_err(err)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::Write;

    pub(crate) const MANIFEST: &str = r#"{"id":"org.example.shelf","name":"Shelf","version":"1.0.0","api":1,"hosts":["api.example.com"],"userHosts":true,"permissions":[{"name":"net"}]}"#;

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

    /// What `plugins/tools/catalog.mjs` (`sameAsThePlayer`, `playerJson`) mirrors: a locale key
    /// written twice keeps the last value but every value must be text, a manifest field written
    /// twice is refused, and so is a byte-order mark.
    #[test]
    fn json_written_twice_or_behind_a_byte_order_mark_reads_as_the_catalog_says() {
        assert_eq!(parse_texts(br#"{"a":"y","a":"x"}"#, "ru").unwrap()["a"], "x");
        assert!(parse_texts(br#"{"a":1,"a":"x"}"#, "ru").is_err());
        assert!(parse_texts("\u{feff}{\"a\":\"x\"}".as_bytes(), "ru").is_err());
        let twice = MANIFEST.replacen(r#""name":"Shelf""#, r#""name":"Other","name":"Shelf""#, 1);
        assert!(serde_json::from_str::<Manifest>(&twice).unwrap_err().to_string().contains("duplicate field"));
        let nested = MANIFEST.replacen(r#"{"name":"net"}"#, r#"{"name":"net","name":"net"}"#, 1);
        assert!(serde_json::from_str::<Manifest>(&nested).unwrap_err().to_string().contains("duplicate field"));
        assert!(serde_json::from_str::<Manifest>(MANIFEST).is_ok());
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
        assert_eq!(std::fs::read_dir(&disk::asides(&root)[0].1).unwrap().count(), 0, "nothing was there before it");
        disk::sweep(&root);
        assert_eq!(Package::read_dir(&dir, false).unwrap(), first);
        let second = Package::read_zip(&zip_of(&[("plugin.json", MANIFEST.as_bytes()), ("main.js", b"2")])).unwrap();
        second.write_to(&dir).unwrap();
        assert_eq!(Package::read_dir(&dir, false).unwrap(), second);
        assert!(!dir.join("locales").exists());
        let aside = disk::asides(&root);
        assert_eq!(Package::read_dir(&aside[0].1, false).unwrap(), first, "the one before is kept until it is known which stays");
        disk::sweep(&root);
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 1);
        let _ = std::fs::remove_dir_all(root);
    }

    /// A pipe says nothing of its size before it is read, as a file that grows does not.
    #[cfg(unix)]
    #[test]
    fn an_archive_is_read_no_further_than_it_may_be_long() {
        let root = temp_dir("grows");
        let pipe = root.join("a.fpplugin");
        assert!(std::process::Command::new("mkfifo").arg(&pipe).status().unwrap().success());
        let to = pipe.clone();
        let writer = std::thread::spawn(move || std::fs::write(to, vec![0; MAX_ARCHIVE as usize + 1024 * 1024]));
        assert!(Package::read(&pipe).unwrap_err().contains("larger than"));
        assert!(writer.join().unwrap().is_err(), "the rest was not read");
        let _ = std::fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_is_not_a_script() {
        let root = temp_dir("link");
        std::fs::write(root.join("plugin.json"), MANIFEST).unwrap();
        std::fs::write(root.join("secret.txt"), "private").unwrap();
        std::os::unix::fs::symlink(root.join("secret.txt"), root.join("main.js")).unwrap();
        assert!(Package::read_dir(&root, false).unwrap_err().contains("plain file"));
        let _ = std::fs::remove_dir_all(root);
    }

    fn refused(files: &[(&str, &[u8])]) -> String {
        let mut all: Vec<(&str, &[u8])> = vec![("plugin.json", MANIFEST.as_bytes()), ("main.js", b"1")];
        all.extend_from_slice(files);
        Package::read_zip(&zip_of(&all)).unwrap_err()
    }

    /// The writer refuses a second file of one name, so the archive is made with another and renamed.
    fn renamed(zip: Vec<u8>, from: &str, to: &str) -> Vec<u8> {
        assert_eq!(from.len(), to.len());
        let (mut zip, from) = (zip, from.as_bytes());
        for at in 0..zip.len() - from.len() {
            if &zip[at..at + from.len()] == from {
                zip[at..at + from.len()].copy_from_slice(to.as_bytes());
            }
        }
        zip
    }

    #[test]
    fn an_archive_with_a_path_out_of_the_package_is_refused_whole() {
        for name in ["../main.js", "a/../../main.js", "/etc/hosts", "C:/main.js", "a\\b.js", "a//b", "./x", "nul\u{0}x"] {
            assert!(refused(&[(name, b"x")]).contains("unsafe name"), "{name}");
        }
    }

    #[test]
    fn one_name_twice_and_two_names_of_one_file_are_refused() {
        assert!(refused(&[("MAIN.js", b"2")]).contains("twice"));
        assert!(refused(&[("locales/pt-BR.json", b"{}"), ("locales/pt-br.json", b"{}")]).contains("twice"));
        let twice = renamed(zip_of(&[("plugin.json", MANIFEST.as_bytes()), ("main.js", b"1"), ("nain.js", b"2")]), "nain.js", "main.js");
        assert!(Package::read_zip(&twice).unwrap_err().contains("twice"));
    }

    #[test]
    fn an_entry_with_a_second_name_is_refused() {
        let with = |other: &[u8]| {
            let mut out = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
            let mut add = |name: &str, bytes: &[u8], other: Option<&[u8]>| {
                let mut options = zip::write::FullFileOptions::default();
                if let Some(other) = other {
                    // The writer takes the checksum of no name; the name's own is put in below.
                    let field = [&[1, 0, 0, 0, 0], other].concat();
                    options.add_extra_data(0x7075, field.into_boxed_slice(), true).unwrap();
                }
                out.start_file(name, options).unwrap();
                out.write_all(bytes).unwrap();
            };
            add("plugin.json", MANIFEST.as_bytes(), None);
            add("main.js", b"1", None);
            add("extra.js", b"2", Some(other));
            let mut zip = out.finish().unwrap().into_inner();
            let mut crc = flate2::Crc::new();
            crc.update(b"extra.js");
            let (made, right) = ([&[1, 0, 0, 0, 0], other].concat(), [&[1], &crc.sum().to_le_bytes()[..], other].concat());
            for at in 0..zip.len() - made.len() {
                if zip[at..at + made.len()] == made {
                    zip[at..at + made.len()].copy_from_slice(&right);
                }
            }
            assert!(zip::ZipArchive::new(std::io::Cursor::new(&zip)).is_ok());
            Package::read_zip(&zip)
        };
        assert!(with(b"main.js").unwrap_err().contains("two names"));
        assert!(with(b"notes.js").unwrap_err().contains("two names"));
        assert_eq!(with(b"extra.js").unwrap().script(), "1");
    }

    #[test]
    fn a_small_archive_that_unpacks_to_a_large_file_stops_at_the_ceiling() {
        let bomb = vec![b' '; 64 * 1024 * 1024];
        let zip = zip_of(&[("plugin.json", MANIFEST.as_bytes()), ("main.js", &bomb)]);
        assert!(zip.len() < 1024 * 1024, "{}", zip.len());
        assert!(Package::read_zip(&zip).unwrap_err().contains("larger"));
        // In a file the player does not read it is never unpacked at all.
        assert!(Package::read_zip(&zip_of(&[("plugin.json", MANIFEST.as_bytes()), ("main.js", b"1"), ("data.bin", &bomb)])).is_ok());
        // And one that lies about its size (both headers) gives no more than it says or an error.
        let size = (bomb.len() as u32).to_le_bytes();
        let mut lying = zip.clone();
        for at in 0..lying.len() - 4 {
            if lying[at..at + 4] == size {
                lying[at..at + 4].copy_from_slice(&10u32.to_le_bytes());
            }
        }
        assert!(Package::read_zip(&lying).is_err());
    }

    #[test]
    fn too_many_files_too_many_languages_and_a_long_text_are_refused() {
        let names: Vec<String> = (0..=MAX_ENTRIES).map(|n| format!("f{n}")).collect();
        assert!(refused(&names.iter().map(|n| (n.as_str(), b"" as &[u8])).collect::<Vec<_>>()).contains("more than"));
        let langs: Vec<String> = (b'a'..=b'z').flat_map(|a| (b'a'..=b'b').map(move |b| format!("locales/{}{}.json", a as char, b as char))).collect();
        assert!(refused(&langs.iter().map(|n| (n.as_str(), b"{}" as &[u8])).collect::<Vec<_>>()).contains("languages"));
        let long = serde_json::json!({ "a": "x".repeat(MAX_LOCALE_TEXT + 1) }).to_string();
        assert!(refused(&[("locales/en.json", long.as_bytes())]).contains("too long"));
    }

    #[test]
    fn a_link_in_an_archive_is_not_a_script() {
        let mut out = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        out.start_file("plugin.json", zip::write::SimpleFileOptions::default()).unwrap();
        out.write_all(MANIFEST.as_bytes()).unwrap();
        out.add_symlink("main.js", "/etc/hosts", zip::write::SimpleFileOptions::default()).unwrap();
        let zip = out.finish().unwrap().into_inner();
        assert!(Package::read_zip(&zip).unwrap_err().contains("plain file"));
    }

    #[test]
    fn an_archive_behind_something_else_and_a_cut_one_are_refused() {
        let zip = zip_of(&[("plugin.json", MANIFEST.as_bytes()), ("main.js", b"1")]);
        assert!(Package::read_zip(&[b"#!/bin/sh\n".as_slice(), &zip].concat()).is_err());
        for cut in [10, zip.len() / 2, zip.len() - 10] {
            assert!(Package::read_zip(&zip[..cut]).is_err(), "{cut}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_of_locales_that_is_a_link_is_refused() {
        let root = temp_dir("locales-link");
        std::fs::write(root.join("plugin.json"), MANIFEST).unwrap();
        std::fs::write(root.join("main.js"), "1").unwrap();
        std::fs::create_dir(root.join("elsewhere")).unwrap();
        std::os::unix::fs::symlink(root.join("elsewhere"), root.join("locales")).unwrap();
        assert!(Package::read_dir(&root, false).unwrap_err().contains("plain folder"));
        let _ = std::fs::remove_dir_all(root);
    }
}
