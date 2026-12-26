# Switching the audio track (macOS)

The results are in [ROADMAP-v2.md](ROADMAP-v2.md), V2-18: a switch takes about 0.1 s and is no slower in version 2
than in version 1. This file keeps what the roadmap does not say. The tables of every condition were here until
commit `e94526e3` (`git show e94526e3:docs/v2-audio-switch.md`).

## The rule

**No seek may follow an `aid` write until the switch's own refresh has finished**, playing or paused; 300 ms was
enough in every trial. mpv seeks the demuxer to fetch the new track's packets, a seek sent within a moment merges
with that one, and the two land on the next keyframe: +0.38 to +1.92 s on a local file, 0.00 to +0.04 s over a link.

So a switch while paused sends no seek either. mpv prepares the new track while paused and plays it in sync: the
first timestamp matched the paused position in all 41 trials that reported one.

## Why no option is set for it

Most of the time is the output being closed and opened again when the new track has another channel layout or rate
(about 48 ms), and the output's own latency (30–40 ms). Two options avoid the first, and both cost more than they save:

- `gapless-audio=yes` keeps the first format for the whole session: a 5.1 film after a stereo one plays as stereo,
  and every later file is resampled to the first rate.
- `audio-channels=stereo` ends 5.1 output for everybody.

## Measuring it again

A small client over libmpv's C API, with `vo=null`, the real `coreaudio` output and the sound muted by mpv, the
player's own audio options, one process for each libmpv. *Audible* is the first moment `audio-pts` advances after
mpv's `starting audio playback` line, extrapolated back, because mpv reports the property only every 40 ms or so.

**Not measured:** Bluetooth and AirPlay outputs (the first to try if a switch feels slow), a torrent whose pieces
have not arrived, and Windows.
