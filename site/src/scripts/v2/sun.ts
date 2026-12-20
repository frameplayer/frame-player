/* What every sun of the version 2 page takes and gives: the live star
   (star-mount.ts) and a picture of it (film.ts). */
export interface SunOptions {
  /** Centre of the disc, as fractions of the canvas width and height (y up). */
  center: [number, number]
  /** Radius, in canvas heights. */
  radius: number
  /** Turn speed, radians a second. */
  spin?: number
  /** Drawing-buffer pixels per CSS pixel, before the device ratio cap. */
  scale?: number
  /** The most pixels the buffer may hold. */
  maxPixels?: number
  /** How strong the wide light around the disc is; 0 (the default) draws none. */
  halo?: number
  /** Read every frame: 0 is a dark disc, 1 a fully lit sun. */
  ignite?: () => number
  /** The time in seconds and the canvas containing this frame; `fresh` is false
      when it still holds the last one (a picture, film.ts). */
  onFrame?: (t: number, source: HTMLCanvasElement, fresh?: boolean) => void
  /** Called once, when there is something to draw with: the star's shaders are built,
      or the picture is here. */
  onReady?: () => void
  /** The star only: how far round it has already turned when it is mounted, in radians. Which
      active regions face the reader is a matter of this, and they are the brightest thing on it. */
  turn?: number
  /** The star only: its clock against the wall's (1). Everything on it moves by this clock —
      the surface, the loops, the eruptions, the turning; `onFrame` still gets real seconds. */
  pace?: number
  /** Start with cheaper atmospheric effects until the GPU reports its cost. */
  startLight?: boolean
}

export interface Sun {
  /** Draws one frame now, whether or not the loop is running. */
  draw(): void
  destroy(): void
}
