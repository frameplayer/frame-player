//! A link to a plugin by its GitHub repository (`?github=<owner>/<repository>`): which file that is.
//!
//! A README is written once and a release comes out many times, so the link names no version and no
//! hash: the plugin is the one `.fpplugin` in the repository's latest release. What vouches for it is
//! the repository, whoever can publish a release there, and the question and the sheet say no more than
//! that. Only GitHub's own API is asked ([`on_the_api`]), without an account, after the viewer's press.
//!
//! "Latest" is GitHub's: the full release its page marks so. Without one that has a plugin, the newest
//! release that has (of the last [`RELEASES`]), a full one before a pre-release, so that a plugin still
//! in its betas can be linked to as well.
use reqwest::Url;
use serde::Deserialize;

use super::failure::{Failure, Kind};
use super::fetch::{checked_address, get_within, parse_hash};

const API: &str = "api.github.com";
/// How many of the latest releases are looked through. Their notes come with them, hence the size.
const RELEASES: usize = 20;
const MAX_ANSWER: u64 = 8 << 20;

/// The file a repository's link stands for.
#[derive(Debug, PartialEq, Eq)]
pub struct ReleaseFile {
    pub url: String,
    pub size: u64,
    /// The SHA-256 GitHub gives for the file, 64 lowercase hex digits; None for an upload from before it did.
    pub digest: Option<String>,
}

#[derive(Debug, Deserialize)]
struct Release {
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<Asset>,
}

#[derive(Debug, Deserialize)]
struct Asset {
    name: String,
    size: u64,
    browser_download_url: String,
    #[serde(default)]
    digest: Option<String>,
}

/// `<owner>/<repository>` as GitHub allows the two, and nothing that could be another path of the API.
pub fn is_repository(text: &str) -> bool {
    let Some((owner, name)) = text.split_once('/') else { return false };
    let plain = |b: u8| b.is_ascii_alphanumeric() || b == b'-';
    (1..=39).contains(&owner.len())
        && owner.bytes().all(plain)
        && !owner.starts_with('-')
        && (1..=100).contains(&name.len())
        && name.bytes().all(|b| plain(b) || b == b'.' || b == b'_')
        && name != "."
        && name != ".."
}

/// The SHA-256 of a file, as GitHub writes it.
pub fn digest_of(bytes: &[u8]) -> String {
    ring::digest::digest(&ring::digest::SHA256, bytes).as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

/// GitHub's API and nowhere else, at every hop: a renamed repository is answered with a redirect within it.
fn on_the_api(url: &Url) -> Result<(), Failure> {
    checked_address(url)?;
    if url.host_str() == Some(API) && url.port().is_none() {
        Ok(())
    } else {
        Err(Failure::new(Kind::BadRedirect { host: API.into() }, "GitHub's API leads elsewhere"))
    }
}

/// Where a release's file is downloaded from: GitHub and the hosts it keeps files on, at every hop. The
/// viewer agreed to a repository on GitHub, so nothing leads the player elsewhere.
pub fn on_github(url: &Url) -> Result<(), Failure> {
    checked_address(url)?;
    let host = url.host_str().unwrap_or_default();
    if url.port().is_none() && (host == "github.com" || host.ends_with(".githubusercontent.com")) {
        Ok(())
    } else {
        Err(Failure::new(Kind::BadRedirect { host: "github.com".into() }, format!("a release's file leads to {host}, which is not GitHub's")))
    }
}

/// The plugin in the latest release of `repository`.
pub async fn latest(repository: &str) -> Result<ReleaseFile, Failure> {
    if !is_repository(repository) {
        return Err(Failure::new(Kind::BadAddress, "not a GitHub repository"));
    }
    // A repository of betas only has no latest release: 404, as for one that is not there.
    if let Some(release) = asked::<Release>(&format!("repos/{repository}/releases/latest")).await?.filter(|r| !r.draft && !r.prerelease) {
        if let Some(file) = package_in(&release, repository)? {
            return Ok(file);
        }
    }
    let releases = asked::<Vec<Release>>(&format!("repos/{repository}/releases?per_page={RELEASES}")).await?.unwrap_or_default();
    newest(&releases, repository)
}

/// What the API answers at `path`; None for what is not there.
async fn asked<T: serde::de::DeserializeOwned>(path: &str) -> Result<Option<T>, Failure> {
    let url = Url::parse(&format!("https://{API}/{path}")).map_err(|e| Failure::new(Kind::BadAddress, format!("not an address: {e}")))?;
    let bytes = match get_within(&url, MAX_ANSWER, on_the_api).await {
        Ok(bytes) => bytes,
        Err(Failure { kind: Kind::Refused { status: 404, .. }, .. }) => return Ok(None),
        Err(failure) => return Err(failure),
    };
    serde_json::from_slice(&bytes).map(Some).map_err(|e| Failure::new(Kind::Unreachable { host: API.into() }, format!("GitHub's answer is not one this player reads: {e}")))
}

/// The newest release with a plugin, a full one before a pre-release.
fn newest(releases: &[Release], repository: &str) -> Result<ReleaseFile, Failure> {
    for prerelease in [false, true] {
        for release in releases.iter().filter(|r| !r.draft && r.prerelease == prerelease) {
            if let Some(file) = package_in(release, repository)? {
                return Ok(file);
            }
        }
    }
    Err(Failure::new(Kind::NoRelease { repository: repository.into() }, format!("{repository} has no release with a plugin")))
}

/// The one package of a release; None where it has none, refused where it has several.
fn package_in(release: &Release, repository: &str) -> Result<Option<ReleaseFile>, Failure> {
    let mut packages = release.assets.iter().filter(|a| a.name.to_ascii_lowercase().ends_with(".fpplugin"));
    let Some(asset) = packages.next() else { return Ok(None) };
    if packages.next().is_some() {
        return Err(Failure::new(Kind::ManyPackages { repository: repository.into() }, format!("a release of {repository} has several plugins")));
    }
    // None is an upload from before GitHub gave them; one this player cannot read is not taken for none.
    let digest = match asset.digest.as_deref() {
        None => None,
        Some(text) => Some(parse_hash(text).ok_or_else(|| Failure::new(Kind::NoHash, format!("a release of {repository} has a digest this player does not read")))?),
    };
    Ok(Some(ReleaseFile { url: asset.browser_download_url.clone(), size: asset.size, digest }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn releases(json: serde_json::Value) -> Vec<Release> {
        serde_json::from_value(json).unwrap()
    }

    fn asset(name: &str) -> serde_json::Value {
        serde_json::json!({ "name": name, "size": 12, "browser_download_url": format!("https://github.com/anna/shelf/releases/download/{name}"), "digest": format!("sha256:{}", "ab".repeat(32)) })
    }

    #[test]
    fn a_repository_is_an_owner_and_a_name() {
        for good in ["anna/shelf", "Anna-1/frameplayer-plugin.shelf_2", "a/b"] {
            assert!(is_repository(good), "{good}");
        }
        for bad in ["", "anna", "/shelf", "anna/", "anna/..", "anna/.", "anna/shelf/releases", "../shelf", "-anna/shelf", "anna/shelf?x=1", "anna/shelf#x", "anna/sh elf", "an.na/shelf", "anna/%2e%2e", "анна/shelf"] {
            assert!(!is_repository(bad), "{bad}");
        }
        assert!(!is_repository(&format!("{}/shelf", "a".repeat(40))) && !is_repository(&format!("anna/{}", "a".repeat(101))));
    }

    #[test]
    fn the_newest_release_with_a_plugin_is_taken_and_a_full_one_first() {
        let picked = |json| newest(&releases(json), "anna/shelf").map(|f| f.url.rsplit('/').next().unwrap_or_default().to_string());
        // A draft never, a release without a plugin passed by, a pre-release only where no full one has one.
        assert_eq!(
            picked(serde_json::json!([
                { "draft": true, "assets": [asset("draft.fpplugin")] },
                { "prerelease": true, "assets": [asset("beta.fpplugin")] },
                { "assets": [asset("notes.txt")] },
                { "assets": [asset("source.zip"), asset("Shelf-1.1.0.FPPLUGIN")] },
                { "assets": [asset("shelf-1.0.0.fpplugin")] },
            ])),
            Ok("Shelf-1.1.0.FPPLUGIN".into())
        );
        assert_eq!(picked(serde_json::json!([{ "prerelease": true, "assets": [asset("beta.fpplugin")] }])), Ok("beta.fpplugin".into()));
        let none = Kind::NoRelease { repository: "anna/shelf".into() };
        assert_eq!(picked(serde_json::json!([])).unwrap_err().kind, none);
        assert_eq!(picked(serde_json::json!([{ "assets": [asset("shelf.zip")] }])).unwrap_err().kind, none);
        let two = picked(serde_json::json!([{ "assets": [asset("a.fpplugin"), asset("b.fpplugin")] }])).unwrap_err();
        assert_eq!(two.wire(), r#"plugin-failure:{"kind":"manyPackages","repository":"anna/shelf"}"#);
    }

    #[test]
    fn a_file_is_held_to_the_digest_github_gives() {
        let found = releases(serde_json::json!([{ "assets": [asset("shelf.fpplugin")] }, { "assets": [{ "name": "old.fpplugin", "size": 1, "browser_download_url": "x", "digest": null }] }]));
        assert_eq!(package_in(&found[0], "anna/shelf").unwrap().unwrap().digest, Some("ab".repeat(32)));
        assert_eq!(package_in(&found[1], "anna/shelf").unwrap().unwrap().digest, None, "an upload from before there were digests");
        let other = releases(serde_json::json!([{ "assets": [{ "name": "a.fpplugin", "size": 1, "browser_download_url": "x", "digest": "sha512:00" }] }]));
        assert_eq!(package_in(&other[0], "anna/shelf").unwrap_err().kind, Kind::NoHash, "never taken for an upload without one");
        assert_eq!(digest_of(b""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    }

    #[test]
    fn only_githubs_api_is_asked() {
        let on = |s: &str| on_the_api(&Url::parse(s).unwrap()).is_ok();
        assert!(on("https://api.github.com/repositories/1/releases/latest"));
        for bad in ["http://api.github.com/x", "https://api.github.com:8443/x", "https://github.com/x", "https://api.github.com.example.net/x", "https://me@api.github.com/x"] {
            assert!(!on(bad), "{bad}");
        }
    }

    #[test]
    fn a_releases_file_comes_from_github_at_every_hop() {
        let on = |s: &str| on_github(&Url::parse(s).unwrap()).is_ok();
        assert!(on("https://github.com/anna/shelf/releases/download/v1/shelf.fpplugin"));
        assert!(on("https://release-assets.githubusercontent.com/x?y=z") && on("https://objects.githubusercontent.com/x"));
        for bad in ["https://plugins.example.com/shelf.fpplugin", "https://github.com.example.net/x", "https://evilgithubusercontent.com/x", "https://github.com:8443/x", "http://github.com/x"] {
            assert!(!on(bad), "{bad}");
        }
    }
}
