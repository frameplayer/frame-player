//! The title of a video behind a link, from the site's own oEmbed endpoint (`native:catalog`'s
//! `oembedTitle`): what the watch history shows for a link the player has not played yet, or played
//! without mpv learning a title. Version 1's `oembed_title` command (its `lib.rs`) without Tauri.
//!
//! **The site's own, deliberately not a third-party aggregator.** YouTube already knows you are
//! watching this video (you are streaming it from them), so asking them its name reveals nothing
//! new. A middleman service learns it for the first time, which is the same objection that keeps
//! subtitle search talking straight to OpenSubtitles. The cost is coverage: only the providers
//! listed here get a name this way. Everything actually played gets one from mpv anyway.

use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(8);

/// The provider's endpoint for a link, or `None` for a site that has none listed here.
fn endpoint(url: &str) -> Option<&'static str> {
    let parsed = reqwest::Url::parse(url).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    match host.strip_prefix("www.").unwrap_or(&host) {
        "youtube.com" | "youtu.be" | "m.youtube.com" | "music.youtube.com" => Some("https://www.youtube.com/oembed"),
        "vimeo.com" | "player.vimeo.com" => Some("https://vimeo.com/api/oembed.json"),
        _ => None,
    }
}

/// The `title` of an oEmbed answer, trimmed; `None` for an answer without one.
fn title_of(body: &serde_json::Value) -> Option<String> {
    let title = body.get("title")?.as_str()?.trim();
    (!title.is_empty()).then(|| title.to_string())
}

fn http() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| reqwest::Client::builder().user_agent("FramePlayer").timeout(TIMEOUT).build().unwrap_or_default())
}

/// The title, or `None` for a site not listed, a failed request or an answer without one: the page
/// keeps the link as it is then, so none of these is an error.
pub async fn title(url: String) -> Result<Option<String>, String> {
    let Some(endpoint) = endpoint(&url) else { return Ok(None) };
    let Ok(request) = reqwest::Url::parse_with_params(endpoint, &[("url", url.as_str()), ("format", "json")]) else { return Ok(None) };
    let body = async {
        let response = http().get(request).send().await.ok()?.error_for_status().ok()?;
        response.json::<serde_json::Value>().await.ok()
    };
    Ok(body.await.as_ref().and_then(title_of))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_listed_providers_are_asked() {
        assert_eq!(endpoint("https://www.youtube.com/watch?v=x"), Some("https://www.youtube.com/oembed"));
        assert_eq!(endpoint("https://youtu.be/x"), Some("https://www.youtube.com/oembed"));
        assert_eq!(endpoint("https://WWW.YouTube.com/watch?v=x"), Some("https://www.youtube.com/oembed"));
        assert_eq!(endpoint("https://music.youtube.com/watch?v=x"), Some("https://www.youtube.com/oembed"));
        assert_eq!(endpoint("https://vimeo.com/1"), Some("https://vimeo.com/api/oembed.json"));
        assert_eq!(endpoint("https://player.vimeo.com/video/1"), Some("https://vimeo.com/api/oembed.json"));
        assert_eq!(endpoint("https://example.com/v.mp4"), None);
        assert_eq!(endpoint("https://notyoutube.com/x"), None);
        assert_eq!(endpoint("magnet:?xt=urn:btih:abc"), None);
        assert_eq!(endpoint("file:///Users/x/youtube.com"), None);
        assert_eq!(endpoint("not a link"), None);
    }

    #[test]
    fn the_title_is_trimmed_and_an_empty_one_is_none() {
        assert_eq!(title_of(&serde_json::json!({ "title": "  A film \n" })), Some("A film".into()));
        assert_eq!(title_of(&serde_json::json!({ "title": "  " })), None);
        assert_eq!(title_of(&serde_json::json!({ "title": 5 })), None);
        assert_eq!(title_of(&serde_json::json!({})), None);
    }
}
