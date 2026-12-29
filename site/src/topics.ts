/** The groups of `/guides`, in the order they are shown; a page names its own in the frontmatter (`topic`). */
export const TOPICS = ['features', 'files', 'picture', 'subtitles', 'compare'] as const
export type Topic = (typeof TOPICS)[number]
