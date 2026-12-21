/*
  A phone, either way up: the page's sun is a picture there, and a short film of
  it in the hero, instead of the live star (scripts/v2/film.ts). A tablet gets
  the same in a computer's sizes. Used as a media query by the hero's `<picture>` and by the script,
  which must agree: the film fades in over that picture.
*/
export const PHONE = '(pointer: coarse) and (max-width: 600px), (pointer: coarse) and (max-height: 600px)'
