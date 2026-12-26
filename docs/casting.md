# Casting to a television

Why casting works as it does, and what televisions were measured to do. The rules that hold the code are in
[`rules/casting.md`](rules/casting.md); AirPlay is in [airplay.md](airplay.md). The longer text was here until commit
`e94526e3` (`git show e94526e3:docs/casting.md`).

**The player hands the television a URL, and the television fetches and decodes the file itself.** mpv draws into a view
of its own, so there are no frames to capture, and the television's own decoder gives the better picture anyway. Only
version 2 encodes a picture again, and only one the television cannot decode ("Converting the picture"). Meanwhile the
player is a remote control, with mpv paused on the same file, so that disconnecting is a seek and never a reopen.

## Two transports, and why both

| | Google Cast | DLNA (UPnP AV) |
|---|---|---|
| Reaches | Chromecast, Android TV, sets with Chromecast built in | Most smart TVs, media renderers |
| Discovery | mDNS `_googlecast._tcp` | SSDP |
| Control | CASTV2 (protobuf over TLS, port 8009) | SOAP over HTTP |
| Plays | what the receiver's app can decode | what the **television** can decode |
| Preparation | often required | usually none |

A Cast receiver is an application with a narrower set of formats than the set it runs on. A DLNA renderer is the
television's own player: a 4K HEVC HDR10 MKV with Dolby audio goes over untouched, seeking included. Neither is
redundant: a Chromecast dongle has no DLNA, and many renderers play only sound.

**Auto takes DLNA when the renderer's own list (`GetProtocolInfo`) has the file's container and the source is a local
file**, and Cast otherwise. The viewer can pin either for a device. A row of the picker states a consequence ("plays as
it is") and is computed from the resolved source, by the code the start itself runs.

## The Cast compatibility ladder

1. **Direct play**: an MP4 or WebM the receiver decodes. The original is served, with ranges.
2. **Prepare**: remuxed into MP4 with `+faststart`, the picture always copied, the sound copied when the receiver takes
   it and encoded otherwise.
3. **Refuse, naming the offender**: a picture it cannot decode. Version 1 stops here; version 2 offers a conversion.

Measured on a 120 s 1080p file, the picture copied:

| Operation | Speed |
|---|---|
| DTS 5.1 → E-AC-3 640k → MP4 | 276× real time |
| DTS 5.1 → Opus 5.1 384k → MP4 | 73× |
| DTS 5.1 → AAC 5.1 384k → MP4 | 43× |
| Remux only, MKV → MP4 | 970×, limited by the disk |

So **the whole file is prepared before playback starts**: about 10 s for a film's remux and 30 s with its sound. After
that the server is a plain range server on a real file. Starting the encode again at each seek would make every seek a
visible reload, and a `+faststart` file cannot be served while it grows: its index is written at the end. Copies are
cached by path, size, time, track and rung.

## HLS, and why it stopped being a choice

Built for a source that is not whole on disk, then measured against a real receiver:

| Container | Video | Audio | Result |
|---|---|---|---|
| TS | H.264 | AAC stereo | plays |
| fMP4 | H.264 | AAC stereo | plays |
| TS | H.264 | AAC 5.1 | starts, then the receiver's app dies |
| TS / fMP4 | H.264 | E-AC-3 | refused |
| TS | H.264 | AC-3 | refused |
| fMP4 | HEVC | AAC | refused |
| either, a master declaring `CODECS` | HEVC or E-AC-3 | — | refused **before fetching a segment** |

The last row says it is the codec and not the packaging. A progressive file reaches the television's decoder, while HLS
goes through the receiver's browser, which has no route for a Dolby bitstream. So HLS is no setting: it is left for a
receiver without DLNA and a source that is not complete, and as a debugging switch.

- **`hlsSegmentFormat` is the format of an *audio* segment.** Beside a muxed stream it made the receiver refuse the load,
  with no reason, after fetching segment zero. Only `hlsVideoSegmentFormat` belongs there.
- **HEVC in fMP4 is tagged `hvc1`.** ffmpeg writes `hev1` without the tag, and Cast and Safari refuse that.

## What a DLNA renderer will and will not do

Measured on one LG set, unless it says otherwise.

- **Seekability is declared in the metadata, not in HTTP headers.** With a bare `<res>` the television grays out its own
  seek buttons before it fetches a byte. It needs the DLNA flags in `protocolInfo`, `size` and `duration`.
- **`Stop` goes before every `SetAVTransportURI`.** A renderer that is playing refuses a new URI with 701.
- **The first `Play` after a set is answered by a dropped connection** while the television brings its player up. Retry.
- **An optimistic state is set before the round trip**, or a poll lands in the gap and the button flips back and forth.
- **A paused renderer may refuse to seek (501)** and goes on reporting the old position. Resume, seek, pause again, and
  let the target outrank the reported position for a while.
- **Audio tracks are the television's to choose**: its AVTransport has no action for them.
- **It does not look at the sound before it plays.** DTS or TrueHD on a set without the decoder is silence, and nothing
  the sender can read says so. Version 2 sends a copy with those tracks as AC-3, when the renderer takes Matroska, does
  not list the codec, and the file is whole.
- **A subtitle beside the file has to be announced; one inside it does not.** Reported on a Samsung. It goes with the
  load, under a token of its own: a second `<res>` of type `text/srt`, `sec:CaptionInfoEx`, and `CaptionInfo.sec` in the
  answer to a request with `getcaptionInfo.sec: 1`. Another choice sends the file again. SubRip and SAMI go byte for
  byte; the rest become plain SubRip through ffmpeg's `text` encoder, since its `srt` one writes ASS sizes as
  `<font size>`. **Not measured on a television.**
- **Volume may be declared and not honored**: one set answers `GetVolume` with `0` at almost full volume. A level is
  believed only after one that is not zero.

## When a transport fails

A container may be listed while the codec in it cannot be decoded, and a renderer says nothing about it. So the failure
is the evidence: a DLNA start that fails falls back to the Cast ladder, and the container counts as refused for that
device until the player quits. What counts as a failure: the load returns an error; the renderer stops before it ever
played; or it fetched bytes and never started playing. The last is visible only because a load is not reported as
"playing" before the renderer says so.

**Nothing fetched is not a fallback case**: that is a firewall, and the other transport uses the same server. Each of
these has a sentence of its own: not reached, the receiver's app would not start, the load refused, nothing fetched.

## Converting the picture (version 2)

(`convert.rs` quotes this section as "Converting for the television".) The rung after "refuse". It is offered with its
cost, and runs by itself only where the viewer allowed that for a television or a kind of file. A session whose renderer
could not open the file first ends like any other, with the reason named, and the offer comes after.

**What it makes.** H.264 High, 8-bit, 4:2:0, from a **hardware encoder only**: `h264_videotoolbox -allow_sw 0` on macOS;
on Windows the first of `h264_nvenc`, `h264_qsv`, `h264_amf`, `h264_mf` that also encodes two frames in a trial of at
most 15 s. A software encoder would fall behind real time. Bitrate 2.5 Mbit/s to 576 lines, 5 to 720p, 8 above; level 4.1
or 4.2 (`41`/`42` for QSV, which takes no dotted form); `-forced_idr 1` for AMF, so that a segment begins with an IDR.
**Larger than 1080p, HDR, or over 8 bits is refused** by the page and again by the host.

**Sound is encoded whenever the conversion does not start at zero.** With `-ss` the picture is cut at the target, while
copied audio packets start at the keyframe before it: 8 s apart on a clip with a keyframe every 10 s
(`a_conversion_from_the_middle_starts_its_sound_with_its_picture`). HLS is always AAC stereo.

**The probe and the encode use one stream index**, never a cover, and the film's length is that stream's and not the
container's. A length that cannot be read is refused: a VOD playlist cannot be written without one.

**Two shapes, one per transport.**

- **Cast: HLS as a VOD still being written.** The whole playlist exists before the first frame, with keyframes forced on
  a 4 s grid. A request for a segment that is not there yet waits up to 25 s. One behind the run, or more than six
  segments ahead, starts the encoder again there, and that run stops at the first segment that exists. Joins are up to
  41.5 ms apart, one frame.
- **DLNA: one MPEG-TS from the playhead, served while it grows**, with no length, `DLNA.ORG_OP=00` and
  `DLNA.ORG_CI=1`. A seek starts the conversion again. A range from the middle gets exactly the bytes that exist, because
  no `Content-Range` can say "to an end not yet known" (RFC 9110). An encode that failed ends the body with an error, so
  that the film does not look finished.

**One encode at a time.** A start takes a new number before it probes and compares it after every wait. Nothing slows the
encoder down: both shapes depend on it being ahead. The copy grows to about 1.2 GB an hour at 576 lines and 3.7 GB at
1080p. The space is checked first, and a watchdog ends the encode when the disk runs low, the folder outgrows its budget,
or nothing is written for 30 s.

**Subtitles are not sent with a converted picture**, and choosing one says so.

Measured on an Apple silicon Mac, the whole HLS run with its sound: 704×400 XviD ~49× real time, 1920×1080 MPEG-4 Part 2
~9×, and ~16× when started again in the middle.

**Not measured yet:** a real television playing either shape, in particular an open range answered without a length; and
any of the four Windows encoders. The QSV level, AMF's IDR and Media Foundation's keyframes are written from
documentation.

## The device check

A check for one device in the picker writes down what a failed cast would need investigating: our address on its subnet,
the Cast port and handshake, the renderer's description and formats, whether it offers `Seek`, what it says about volume.
It starts nothing on the television, so it cannot test the firewall.

## Privacy

- The server answers for exactly one file behind a random 128-bit token that dies with the session, never a directory.
- A file under a private root is cast without its name: the URL is the token and the extension, which receivers probe by,
  and the load has no title.
- Nothing opens at the start. Discovery runs while the picker is open, only browses, and announces nothing.

## Networking

**The server binds the interface whose subnet holds the device**, never all of them. SSDP too needs a socket for each
interface with the multicast interface set: the routing table may otherwise send the query into a virtual adapter, and
discovery reports an empty network.

**Discovery has to survive being denied.** A permission or firewall prompt is answered after the search began, and a
socket refused meanwhile stays refused, so mDNS is made again after a few empty polls. The panel never says "nothing
found" while it is still looking. On macOS a command-line probe proves nothing ([macos.md](macos.md), "Permissions").

**Multicast may not cross the router, and unicast usually does.** With a machine on a cable or 5 GHz and a television on
2.4 GHz, only being *found* fails, so every address is also asked directly (`lan_sweep.rs`): Cast by a connection to
`:8009` and `GET :8008/setup/eureka_info`, DLNA by a unicast `M-SEARCH`. A precaution: no router that drops multicast has
been tested. What was measured:

- An mDNS query sent to the device's own address gets no answer from a Cast device in any form, while a router answers
  the same packet.
- A /24 takes 18 s at 48 connections in flight and 6 s at 128. The connect gets 3 s, because a soundbar on Wi-Fi power
  save missed 1.5 s once.
- **On macOS over Wi-Fi a burst of 32 sends gets `EAGAIN` from the nineteenth on.** tokio waits for the socket to become
  writable, which on one network never came and stopped the search for good. The datagrams therefore go out as plain
  system calls, eight to a burst, and the search stops waiting for the sweep after twice its round.
- **The slowest device must cost only itself.** One address that accepts and never replies held every renderer back, so
  every description is read at once and each renderer is shown when its own is done (~0.1 s, with the round ending at 5).

Nothing helps on a network that keeps its clients apart: the television could not fetch from us either.

## Deliberately not done

- **Screen mirroring and Miracast**: no frames to send, and no Miracast on macOS.
- **AirPlay on Windows**: Apple publishes no sender, so it would be a reimplementation of a closed protocol with no
  specification, for an Apple TV fed from a Windows machine; most sets with AirPlay also speak DLNA. **Its legal standing
  was not assessed**, which is a further reason not to start.
- **A Cast receiver of our own**: the same decoders, for the price of an app id and a hosted page.
- **`rust_cast`**: it holds a lock across a blocking read with no timeout, so a command can wait for the 5 s heartbeat.
- **DIAL**: it starts only applications already installed.
