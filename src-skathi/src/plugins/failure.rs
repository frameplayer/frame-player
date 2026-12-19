//! What went wrong with the catalog or a download, as the page is told it: a kind, and the host or the
//! id it concerns where the viewer needs to know which. The page says it in the viewer's language
//! (`app/src/lib/plugins/failure.ts`); the sentence of the host's, with its address and its cause, goes
//! to the log and nowhere else.
//!
//! A download from a link keeps the host it failed at: which server refused is a cue the viewer is owed.
//! The catalog's own failures name nothing, since the catalog has one address.
use serde::Serialize;

/// What a failure told to the page begins with; the kind follows as JSON.
pub const PREFIX: &str = "plugin-failure:";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Kind {
    /// The index is not there (404, 410), or its server is not reached, not answering or too slow.
    CatalogUnavailable,
    /// The index is there and is not one to believe: its signature, its contents, its sequence.
    CatalogUnverified,
    /// The index is of a format this player cannot read.
    CatalogOutdated,
    /// The signed index does not list the plugin.
    NotListed { id: String },
    /// The file is not the one the catalog lists for its id: another size or another plugin.
    CatalogMismatch,
    /// The signed index lists another release of the plugin (another version, address or hash) than the
    /// one its first question showed: nothing is downloaded, and the viewer is asked again about this one.
    CatalogChanged { id: String },
    /// The server was not found or the connection broke.
    Unreachable { host: String },
    /// The server answered with something other than the file.
    Refused { host: String, status: u16 },
    TooLarge { host: String, mib: u64 },
    /// A redirect that leads nowhere, or on and on.
    BadRedirect { host: String },
    /// Too slow; `host` is empty where the whole download, not one server, ran out of time.
    Slow { host: String },
    /// Not HTTPS, at the first address or at a redirect.
    NotHttps,
    /// An address with a user name or a password in it.
    Credentials,
    /// An address, or a name, of a private network.
    PrivateAddress { host: String },
    /// Not an address at all.
    BadAddress,
    /// The link carries no hash this player reads.
    NoHash,
    /// The file is not the one the link promised: its hash is another.
    Mismatch,
    /// The file of a repository's release is not a package this player reads; why is in the log.
    BadPackage,
    /// No release of the GitHub repository has a plugin in it, or there is no such repository.
    NoRelease { repository: String },
    /// The release has several packages, and nothing says which one the link means.
    ManyPackages { repository: String },
    /// Another plugin is being downloaded.
    Busy,
    /// The download the sheet was for is gone.
    Gone,
    /// The plugin runs from a developer's folder, which a link does not replace.
    DevFolder { id: String },
    /// The package is an older version than the one installed, which no way in replaces.
    Older { id: String, version: String, installed: String },
    /// The plugin the sheet said would be replaced changed while it was up (another player on the same
    /// data folder installed, removed or changed it): the viewer is asked again, about what is there now.
    Changed { id: String },
    /// Another player on the same data folder held the plugins' state for longer than a change waits:
    /// nothing was changed, and the viewer tries again.
    Locked,
    /// The plugins' state cannot be locked for a reason of the disk's (a folder or a lock file that cannot
    /// be made or opened): nothing was changed, and trying again does not help until that changes.
    Unwritable,
}

/// A failure: its kind for the page, its detail for the log.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Failure {
    pub kind: Kind,
    pub detail: String,
}

impl Failure {
    pub fn new(kind: Kind, detail: impl Into<String>) -> Self {
        Self { kind, detail: detail.into() }
    }

    /// The same detail, another kind: a download's failure as the catalog's.
    pub fn with_kind(self, kind: Kind) -> Self {
        Self { kind, ..self }
    }

    /// The same kind, the detail said in a wider sentence.
    pub fn within(self, before: &str) -> Self {
        Self { detail: format!("{before}: {}", self.detail), ..self }
    }

    /// What the page receives: the kind alone.
    pub fn wire(&self) -> String {
        format!("{PREFIX}{}", serde_json::to_string(&self.kind).unwrap_or_else(|_| "{}".into()))
    }
}

/// A failure reaches the page this way, its detail written to the log first.
impl From<Failure> for String {
    fn from(failure: Failure) -> String {
        eprintln!("[plugins] {}", failure.detail);
        failure.wire()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_gets_the_kind_and_the_log_the_detail() {
        let f = Failure::new(Kind::Refused { host: "plugins.example.com".into(), status: 404 }, "plugins.example.com answered 404");
        assert_eq!(f.wire(), r#"plugin-failure:{"kind":"refused","host":"plugins.example.com","status":404}"#);
        assert_eq!(Failure::new(Kind::CatalogUnavailable, "x").wire(), r#"plugin-failure:{"kind":"catalogUnavailable"}"#);
        let told: String = Failure::new(Kind::NoHash, "the link carries no hash").into();
        assert!(!told.contains("carries"), "{told}");
    }
}
