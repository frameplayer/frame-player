interface Place {
  x: number;
  y: number;
}

/**
 * Whether a `pointermove` is the pointer's own move. A window that changes under a resting pointer sends one too, and
 * the event's coordinates and movement are the window's: the pointer's place on the screen decides, and where the host
 * does not know it, the event's movement. The first place known counts as a move.
 */
export class PointerMoves {
  #was: Place | null = null;

  moved(at: Place | null, e: { movementX: number; movementY: number }): boolean {
    const was = this.#was;
    this.#was = at;
    return at ? at.x !== was?.x || at.y !== was?.y : e.movementX !== 0 || e.movementY !== 0;
  }
}
