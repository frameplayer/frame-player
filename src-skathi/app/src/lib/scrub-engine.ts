/**
 * The scrub engine as the seek gestures see it (`$host/scrub`, ROADMAP-v2 V2-42): whether it has the film that is
 * playing, asked anew as each gesture begins, since a filter or a colour setting may have changed what mpv draws.
 * Until it has answered, and where it says no, the gesture seeks mpv.
 */
import { scrubEnd, scrubGo, scrubOpen } from '$host/scrub';

export class ScrubEngine {
  #film = '';
  #has = false;
  /** The engine's pictures are on the screen, or on their way there. */
  #shows = false;

  /** A gesture may begin over `film`; '' for one the engine is not to be asked for. */
  arm(film: string) {
    if (film !== this.#film) this.#has = false;
    this.#film = film;
    if (!film) return;
    void scrubOpen(film).then(
      (ok) => {
        if (this.#film === film) this.#has = ok;
      },
      () => {},
    );
  }

  /** Shows the picture at `pos`: false when the engine has no such film, and mpv is to be sent there. */
  go(film: string, pos: number): boolean {
    if (!this.#has || film !== this.#film) return false;
    this.#shows = true;
    scrubGo(pos);
    return true;
  }

  /** The gesture's pictures are the engine's. */
  get shows(): boolean {
    return this.#shows;
  }

  /** The gesture is over: `sent` when mpv is about to be sent to its end. */
  end(sent: boolean) {
    if (!this.#shows) return;
    this.#shows = false;
    scrubEnd(sent);
  }
}
