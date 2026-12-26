---
paths:
  - "src-skathi/app/src/lib/onboarding*.ts"
  - "src-skathi/app/src/lib/demo*.ts"
  - "src-skathi/app/src/lib/presets*.ts"
  - "src-skathi/app/src/lib/components/Onboarding*.svelte"
  - "src-skathi/app/src/lib/components/{HabitsChoices,ClickChoices,FromChoices,ImportChoices}.svelte"
  - "src-skathi/shaders/onboarding*"
---

# Onboarding and its demo (version 2)

The set-up panel, its height, and the film that is not a film behind it.

## The panel

- **One panel, and a list of steps behind it** (`onboarding-steps.ts`, tested), decided as it opens: a step whose subject the host or the machine does not have is not in it. Dots, Back and the × are there only with a second step. Every choice is the settings' own state, written as it is made; leaving by its own ways marks it finished; a film opened over it does not, nor does closing the look step opened alone (`finishOnboarding`). Enter is the primary button unless the keyboard is on a control, Escape closes what is above the panel and leaves fullscreen first, Tab goes round inside (`panelKey`, `onPanelKey`).
- **Habits (`HabitsChoices.svelte`) are pictures that say what the value does**: a click's shows a single and a double click on rows of their own, in the order both, pause, nothing (`VIDEO_CLICK_CHOICES`, the settings' too). The cards carry short words (`onb.click_*`), the settings' full names are their label and tooltip. Only the chosen picture moves, none under reduced motion.
- **A right click while onboarding is up opens no context menu** but `OnboardingMenuLater.svelte`, one disabled row (`onb.menu_later`), placed by `pointAxis`, gone at a press elsewhere, Escape, a resize or a blur.
- **Onboarding has one height, and the window opens at it.** `onboarding-size.ts` holds it per system, language and, on Windows, the display's scale; `boot.ts` sizes the window before it is shown (`openTall`), and "Open setup" grows it (`growWindow`). The table holds the tallest step per system and language (on macOS the done step in Russian and English, the look in Chinese). Changing what the panel holds means measuring again with `room` and `boxes:.onb-panel` of `FPUI_GLASS_SEQ` and changing the table; `makeRoom` covers what a number is short of, visibly. Russian on Windows is derived, except at 150 %.
- **So nothing on the panel changes its height**: what is not shown keeps its place, and with a second step the panel is as tall as the taller (the hidden one is measured in `.onb-ghosts`).
- **The height lent to a low window is given back** when onboarding ends, unless it was sized by hand meanwhile; it is not remembered as the window's geometry, and a film opened over it is fitted from the frame before (`heading`).

## The demo

- **A demo is a file to the player, so everything that records a file asks first.** mpv plays a synthetic source under a shader (`demo.svelte.ts`), its made-up title, length and chapters held in the mirrors (`holdsMirror`, in `applyProperty`). The position, the title cache, the update snapshot, Now Playing, the title lookup, the torrent poll and the upscaler check `demo.on` or `isDemoSource`; anything new that remembers or publishes what plays needs the same line. The title bar says `onb.window_title`. A real file takes the demo down (`yieldToFile`), and onboarding never starts over a file.
- **Its backdrop is laid out in the window, not fitted like a film**: `keepaspect=no` and a shader in `target_size` pixels, counted from the window's middle in one unit, so any two sizes show one picture at two scales. The viewer's `keepaspect` and shaders go back (`restoreShaders`) before a real file is shown. The host is told (`window_picture_laid_out`), and a fullscreen change then fills the moving box (`similar_hold`, `live_resize.rs`); a film's hold is untouched.
- **The shield over the demo takes every pointer event and answers by the boxes under it** (`Onboarding.svelte`): the picture drags the window and takes a double click as fullscreen, the seekbar gets its preview through `onSeekHover` with a still of the backdrop (`stageThumbs` cuts the thumbnail service off, and the film before with it). What is the viewer's is lifted over it (`LIVE`): fullscreen always, mute and volume while the demo has a sound. It sets its own `cursor`, or those under it show.
- **The demo's sound never touches the volume or the mute.** It is a second output of the source (`demo-audio.ts`): the shipped loop decoded once and repeated by `aloop`, never `amovie`'s `loop`, which does not join; `demoGain` fades it, and a window that cannot be seen parks the demo. Whether there is a sound is read from mpv (`demo.heard`); a source that does not open with it is opened without and nothing is said (`demoFailed`). `FPUI_ONBOARDING_AUDIO=off` silences it.
