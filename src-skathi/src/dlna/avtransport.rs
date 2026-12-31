//! The AVTransport sequences that take more than one action: a seek that learns which unit the
//! renderer speaks, and a load (`Stop`, the URI with its metadata, `Play` until it has started).

use std::sync::{Arc, Mutex};

use super::control::{answered, http, soap};
use super::metadata::{didl, didl_live};
use super::xml::{escape_text, tag};
use super::{set_state, DlnaService, DlnaState, AVTRANSPORT, PLAY_BUDGET, PLAY_RETRY};

/// `H:MM:SS` (what AVTransport speaks) from seconds, and back.
fn hms(seconds: f64) -> String {
    let total = seconds.max(0.0) as u64;
    format!("{}:{:02}:{:02}", total / 3600, (total % 3600) / 60, total % 60)
}

pub(super) fn parse_hms(text: &str) -> Option<f64> {
    let mut secs = 0.0;
    for part in text.trim().split(':') {
        secs = secs * 60.0 + part.parse::<f64>().ok()?;
    }
    Some(secs)
}

/// The `Seek` units worth trying, in order of preference. A ladder at run time rather than a reading
/// of the SCPD's `A_ARG_TYPE_SeekMode`: some devices implement only `ABS_TIME`, and one that declares
/// both may still refuse one. No byte modes: `X_DLNA_REL_BYTE` needs the container's index.
const SEEK_UNITS: [&str; 2] = ["REL_TIME", "ABS_TIME"];

/// Seek, learning which unit this device speaks and then keeping to it.
pub(super) async fn seek_to(
    client: &reqwest::Client,
    control: &str,
    state: &Arc<Mutex<DlnaState>>,
    target: f64,
) -> Result<(), String> {
    let known = state.lock().unwrap_or_else(|p| p.into_inner()).seek_unit;
    let units: Vec<&'static str> = match known {
        Some(u) => vec![u],
        None => SEEK_UNITS.to_vec(),
    };
    let mut last = None;
    for unit in units {
        let args = format!("<Unit>{unit}</Unit><Target>{}</Target>", hms(target));
        match soap(client, control, AVTRANSPORT, "Seek", &args).await {
            Ok(_) => {
                set_state(state, |s| s.seek_unit = Some(unit));
                return Ok(());
            }
            Err(e) => {
                eprintln!("[dlna] {e}");
                last = Some(e);
            }
        }
    }
    Err(last.unwrap_or_else(|| "Seek: no unit accepted".into()))
}

/// A load the renderer itself turned down, as the page reads it: `refused:<phase>:<mime>:` and the
/// renderer's own words. The phase is `set_uri` or `play` (it never started within the budget). The
/// page answers it like a failure the poll sees (the Cast ladder, the offer to convert), which it
/// does not do for a failure of our own.
pub(crate) fn refused(phase: &str, mime: &str, said: &str) -> String {
    format!("refused:{phase}:{mime}:{said}")
}

/// How a load's `Play` budget ended.
#[derive(Debug, PartialEq, Eq)]
enum PlayOutcome {
    /// It plays, or it is still `TRANSITIONING` and answering.
    Started,
    /// It answered to the end and never started.
    Refused,
    /// The last status asked went unanswered at the transport level, whatever it said before.
    Lost,
}

/// Whether a `GetTransportInfo` answer says the renderer gave up on the stream.
pub(super) fn errored(info: &str) -> bool {
    tag(info, "CurrentTransportStatus").is_some_and(|s| s.eq_ignore_ascii_case("ERROR_OCCURRED"))
}

fn play_outcome(playing: bool, starting: bool, heard: bool) -> PlayOutcome {
    if playing {
        PlayOutcome::Started
    } else if !heard {
        PlayOutcome::Lost
    } else if starting {
        PlayOutcome::Started
    } else {
        PlayOutcome::Refused
    }
}

/// Set and play `url` on the renderer of the session `control` names; a session that is no longer
/// that renderer's is refused. `mime` is final: the caller negotiated it against that renderer's
/// list, and the LAN server already answers with it.
#[allow(clippy::too_many_arguments)]
pub(super) async fn load_url(
    service: &Arc<DlnaService>,
    ticket: u64,
    control: &str,
    url: String,
    mime: String,
    size: u64,
    duration: Option<f64>,
    position: f64,
    title: Option<String>,
    caption: Option<(String, &'static str)>,
    live: bool,
) -> Result<(), String> {
    // Asked before every command and after every answer: an older load stops where it is the moment
    // a newer one is asked for. The caller holds `service.loading` (`begin_turn` in mod.rs), so the
    // newer one waits for this to.
    let superseded = || (!service.newest_load(ticket)).then(|| super::SUPERSEDED.to_string());
    if let Some(e) = superseded() {
        return Err(e);
    }
    let (state, seeks) = {
        let inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
        let session = inner.session.as_ref().ok_or("not connected")?;
        if session.device.control_url != control {
            return Err("the renderer changed during the load".into());
        }
        (session.state.clone(), session.seeks.clone())
    };
    // A seek of the film before, already on the wire, is waited for; one that waits finds this film.
    seeks.ask();
    let before = seeks.turn.lock().await;
    if let Some(e) = superseded() {
        return Err(e);
    }
    // What belongs to the film is reset for the next episode; what belongs to the renderer stays:
    // the seek unit it answered to and what it says of its volume.
    set_state(&state, |s| {
        s.state = "loading".into();
        s.error = None;
        s.time = position;
        s.reported_at = None;
        s.duration = duration.unwrap_or(0.0);
        s.saw_playing = false;
        s.seek_target = None;
        s.start_at = super::StartAt::new(position);
        s.settle_until = None;
        s.media += 1;
    });
    drop(before);

    let client = http();
    // Stop before Set, always: a renderer already playing refuses a new URI (measured: UPnP 701
    // "Transition not available"). Best-effort: on an idle one its failure says nothing.
    let _ = soap(client, control, AVTRANSPORT, "Stop", "").await;
    if let Some(e) = superseded() {
        return Err(e);
    }
    let name = title.unwrap_or_else(|| "Frame Player 2".into());
    // The server that issued the URL percent-encodes it; escaped anyway, so that this call does not
    // depend on it.
    let args = format!(
        "<CurrentURI>{}</CurrentURI><CurrentURIMetaData>{}</CurrentURIMetaData>",
        escape_text(&url),
        if live {
            didl_live(&url, &mime, &name, duration)
        } else {
            didl(&url, &mime, &name, size, duration, caption.as_ref().map(|(u, m)| (u.as_str(), *m)))
        }
    );
    if let Err(e) = soap(client, control, AVTRANSPORT, "SetAVTransportURI", &args).await {
        eprintln!("[dlna] {e}");
        // Failed after a newer load was asked for: the state is the newer one's.
        if let Some(e) = superseded() {
            return Err(e);
        }
        set_state(&state, |s| {
            s.state = "error".into();
            s.error = Some("load_failed".into());
        });
        // A renderer that said nothing (unreachable, timed out) has refused nothing, and the page
        // must not remember this file's kind as refused.
        return Err(if answered(&e) { refused("set_uri", &mime, &e) } else { e });
    }
    // A refused `Play` is not a verdict: setting the URI is what makes the TV bring its player up,
    // and until then it answers with a dropped connection or UPnP 701 while already fetching the
    // file (measured on the LG: a 10 GB MKV was `TRANSITIONING` for ~18 s). So the renderer is asked
    // what it is doing: it has started if it answers `Play`, reports `PLAYING`, or reports
    // `TRANSITIONING`. Only "not started when the budget runs out" is a failed load.
    let mut playing = false;
    let mut starting = false;
    let mut refusal: Option<String> = None;
    // Whether the renderer answered the status asked after the last `Play`: only then is "never
    // started" its refusal and not a television that went away.
    let mut heard = false;
    // What the last status call failed with, when it failed at the transport level.
    let mut lost: Option<String> = None;
    let deadline = std::time::Instant::now() + PLAY_BUDGET;
    loop {
        if let Some(e) = superseded() {
            return Err(e);
        }
        match soap(client, control, AVTRANSPORT, "Play", "<Speed>1</Speed>").await {
            Ok(_) => {
                playing = true;
                break;
            }
            // Printed unconditionally: the renderer names its own reason, which `load_failed` hides.
            Err(e) => {
                eprintln!("[dlna] {e}");
                refusal = Some(e);
            }
        }
        // Superseded while `Play` was on the wire: no status probe for a load nobody waits for.
        if let Some(e) = superseded() {
            return Err(e);
        }
        let info = soap(client, control, AVTRANSPORT, "GetTransportInfo", "").await;
        heard = match &info {
            Ok(_) => true,
            Err(e) => answered(e),
        };
        lost = info.as_ref().err().filter(|_| !heard).cloned();
        if let Ok(info) = info {
            // Read before the state: it comes beside `PLAYING` or `STOPPED`, and an earlier
            // `TRANSITIONING` was for a stream it has since given up on.
            if errored(&info) {
                refusal = Some("renderer reported ERROR_OCCURRED".into());
                starting = false;
                break;
            }
            match tag(&info, "CurrentTransportState").unwrap_or("") {
                "PLAYING" => {
                    playing = true;
                    break;
                }
                "TRANSITIONING" => starting = true,
                _ => {}
            }
        }
        if std::time::Instant::now() >= deadline {
            break;
        }
        tokio::time::sleep(PLAY_RETRY).await;
    }
    if let Some(e) = superseded() {
        return Err(e);
    }
    match play_outcome(playing, starting, heard) {
        PlayOutcome::Started => {}
        outcome => {
            set_state(&state, |s| {
                s.state = "error".into();
                s.error = Some("load_failed".into());
            });
            let said = refusal.unwrap_or_else(|| "renderer never accepted Play".into());
            return Err(match outcome {
                PlayOutcome::Refused => refused("play", &mime, &said),
                _ => lost.unwrap_or(said),
            });
        }
    }
    // Where the film is to begin, which the viewer may move while the load runs. A first try: a
    // renderer still `TRANSITIONING` has not read the container's index and refuses, or accepts and
    // ignores it, so the poll asks again until it is there (`StartAt`). A refusal here means "too
    // early", not "wrong unit": `seek_to` remembers only what succeeded.
    let mut sent = None;
    loop {
        // A newer load or a disconnect asked for while the seek was on the wire owns the state.
        if let Some(e) = superseded() {
            return Err(e);
        }
        let target = {
            let mut s = state.lock().unwrap_or_else(|p| p.into_inner());
            let wanted = s.start_at.as_ref().map(|at| at.target);
            if wanted == sent {
                // "buffering", not "playing": accepting `Play` says nothing about decoding what was
                // fetched, and claiming playback here would hide a television that takes the file and
                // shows nothing. The poll reports the truth a second later.
                s.state = "buffering".into();
            }
            if wanted == sent { None } else { wanted }
        };
        let Some(target) = target else { break };
        let _one_at_a_time = seeks.turn.lock().await;
        let _ = seek_to(client, control, &state, target).await;
        sent = Some(target);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{play_outcome, PlayOutcome};

    /// A television that said `TRANSITIONING` and then stopped answering has neither started nor
    /// refused: the load fails with the transport's own error.
    #[test]
    fn a_renderer_that_was_starting_and_went_away_is_lost_not_started() {
        assert_eq!(play_outcome(false, true, false), PlayOutcome::Lost);
        assert_eq!(play_outcome(false, false, false), PlayOutcome::Lost);
        // Still answering, still preparing: a slow start, given its time.
        assert_eq!(play_outcome(false, true, true), PlayOutcome::Started);
        assert_eq!(play_outcome(false, false, true), PlayOutcome::Refused);
        assert_eq!(play_outcome(true, false, false), PlayOutcome::Started);
    }
}
