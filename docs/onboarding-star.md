# The star behind onboarding

Version 2's first-run set-up plays a clip of a star under its glass. This file says how the clip
(`src-skathi/shaders/onboarding-star.mp4`) was made, what the shader beside it adds, and why the work
is split the way it is.

## What is where

- **The clip** holds everything that is expensive to draw: the surface's currents and filaments, the
  active regions, the arcs at the limb, the eruption, the near corona. It is 2368x2072 AV1, 10-bit,
  30 frames a second, 18 seconds, the disc in the middle with a radius of 740 px.
- **The shader** (`onboarding-star.glsl`) places the clip in the window and draws the rest per window
  pixel: the finest layer of the surface (convection cells), the wide halo, the kindling, the grain
  against banding, and the shift of the palette towards red (`sun_red`, 0.7).

- **The still** (`src-skathi/app/src/lib/demo-frame.ts`) is one frame of both, 320x180, for the seek
  preview and the pictures beside the choices: a synthetic source has no storyboard. It was taken by mpv
  with the shader and the options onboarding passes, in a 1280x720 window, at 4 s with `sun_kindle=0`
  and `sun_freeze=4`. A new backdrop needs a new still.
  The settings' picture of the look has a larger one, taken the same way and cut to 5:2
  (`look-still.ts`, 1200x480).

The shader lays the picture out in the window's own pixels, as `onboarding-sun.glsl` does, and fades
the clip out along an ellipse inside its frame. The halo has no edge, so a window of any shape shows
no bars and no cut light.

## Why the cells are not in the clip

They were, and a fullscreen window looked soft. Two things caused it, measured on the same patch of
the disc: the clip was enlarged 1.6 times, and the codec had smoothed the cells away. The second was
worse. The cells are a few pixels across and never still, so they are noise to a codec:

| AV1, by three seconds of it | crf 30 | crf 36 |
|---|---|---|
| with the cells, 18 s | 36 MB | 17 MB |
| without them, 18 s | 17 MB | 10 MB |

Drawn live they cost the GPU one cell noise per pixel of the disc, are as sharp as the window, and run
on over the clip's join.

## How the clip was rendered

The star is `star.slang` of [skathi-shader-collections](https://github.com/argon-chat/skathi-shader-collections)
(MIT) at `420898d`, its preset "Sun · G2", rendered frame by frame in a browser's WebGPU canvas with the
clock stepped by 1/30 s. Changed for it:

- `photosphere()`: `t = sun.seconds * 12`. The surface's own clock is slow; at this rate the pattern
  changes about as fast as the earlier sun's (compared by the correlation of a patch with itself half a
  second and a second later). Everything else keeps its speed.
- `photosphere()`: `grains` a constant -0.08 and `small` 0, the two layers the shader draws.
- Parameters: `zoom` 0.7143, `rotation` 0, `stars` 0, `reach` 0.45, `ejections` 0.8, `cmePhase` 0.8; speed 1;
  the pixel cap of the player lifted so that the picture is rendered at the clip's size.

630 frames: the last 90 are dissolved into the first 90, which leaves 540. Eighteen seconds is the
period of the shader's eruption, so it meets itself at the join. `rotation` is 0 for the same reason: a
turning disc would show twice during the dissolve.

Encoded with SVT-AV1, preset 4, crf 34, one key frame, `enable-tf=0`, BT.709 limited range.

**The join.** Its one trace is the key frame: the first frame is a little crisper than the last, 5.3
against the usual 2.2 in mean difference of neighbouring frames (10-bit luma). Passing the loop through
the codec twice, so that the key frame starts from an equally soft picture, brought it to 4.7 and was
not worth the second generation.

## What it costs

Set-up in a 1728x997 window at 2x on an M3 Max, the whole player: 71 % of a core against 43 % for the sun
drawn by its shader (`FPUI_ONBOARDING_SUN=detail`), and 1.6 GB against 1.0 GB. The clip is decoded in
software, inside the demo's filter graph, where it and the music are one source. `movie` is told two
decoding threads: with one per core the decoder alone held 150 MB more.

On Windows (Ryzen 7 9800X3D, RTX 5080, a 4K display in HDR), in a window and in fullscreen: 82 and 90 % of a
core against 71 and 64 %, private memory 1.12 and 1.28 GB against 0.59 and 0.76 GB, GPU load 10 and 15 %
against 9 and 14 %.

**Afterwards.** At the end of a file mpv keeps the packets still queued in a pool, data and all, and frees
them as the next file asks for new ones. On the start screen nothing asks, and up to 400 MB of raw frames
stayed until the first film. `stopDemo` therefore plays a 16x16 picture at 1000 frames a second for a
quarter of a second first (`rinse`): on the M3 Max the player settles at 418 MB after the star and 406 MB
after the earlier sun, where it was 936 MB.

**The queue has to be wide.** The packets of the demo's source are raw frames, 16 MB each, and mpv's own
limit of 150 MiB holds ten. An audio output that buffers more than that third of a second drained the
sound, restarted it over and over, and the picture ran at three quarters of its speed while no counter
showed a dropped frame. `demo.svelte.ts` (`QUEUE`) raises the limit for this source alone and reads
nothing ahead. A test run with `ao=null` is such an output: judge speed by the clock in the bar.

If the clip does not open, the demo draws the earlier sun (`demoFailed`).
