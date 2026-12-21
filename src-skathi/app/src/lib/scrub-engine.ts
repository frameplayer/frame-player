/**
 * The scrub engine as the seek gestures see it (`$host/scrub`, ROADMAP-v2 V2-42): whether it has the film that is
 * playing, asked anew as each gesture begins, since a filter or a colour setting may have changed what mpv draws.
 * Until it has answered, and where it says no, the gesture seeks mpv.
 */
import { scrubEnd, scrubGo, scrubOpen } from '$host/scrub';

/** The host closes a film 20 s after its last gesture; asked again before that, it answers at once. */
const OPEN_MS = 15_000;

export class ScrubEngine {
  #film = '';
  #has = false;
  /** The engine's pictures are on the screen, or on their way there. */
  #shows = false;
  /** When the host last had to do with the film, and so has it open. */
  #used = -Infinity;
  /** When the host was asked, or said no. */
  #asked = -Infinity;
  /** Where the gesture begins, until its first picture is asked for. */
  #from: number | null = null;

  /** A gesture may begin over `film`, from `from`; '' for one the engine is not to be asked for. */
  arm(film: string, from: number | null = null): Promise<boolean> {
    this.#from = from;
    if (film !== this.#film) this.#has = false;
    this.#film = film;
    if (!film) return Promise.resolve(false);
    this.#asked = performance.now();
    return scrubOpen(film).then(
      (ok) => {
        if (this.#film !== film) return false;
        this.#has = ok;
        this.#used = performance.now();
        return ok;
      },
      () => false,
    );
  }

  /** The film is open: a picture asked for now comes, with nothing to wait for first. */
  ready(film: string): boolean {
    return this.#has && film === this.#film && performance.now() - this.#used < OPEN_MS;
  }

  /** Asked for this film a moment ago, and the answer is no or still to come: a key's repeats are not to ask again. */
  unanswered(film: string): boolean {
    return !this.#has && film === this.#film && performance.now() - this.#asked < OPEN_MS;
  }

  /** Shows the picture at `pos`: false when the engine has no such film, and mpv is to be sent there. */
  go(film: string, pos: number, only = false): boolean {
    if (!this.#has || film !== this.#film) return false;
    this.#shows = true;
    this.#used = performance.now();
    scrubGo(pos, this.#from, only);
    this.#from = null;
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
