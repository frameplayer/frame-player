export function indexOf(entries: readonly Record<string, unknown>[], sequence: number, generated: string): string
export const SEQUENCE_FLOOR: number
export function revisionsOf(git: (args: string[]) => string): string | null
export function sequenceOf(revisions: string | null | undefined, options: { ci: boolean; now: number }): number
export const RESERVED_IDS: readonly string[]
export function isReserved(id: string): boolean
export const MAX_INDEX_BYTES: number
export function tooLong(bytes: number): void
