/* Addresses outside the site that more than one of version 2's pages links to. */

export const GITHUB = 'https://github.com/frameplayer/frame-player'

/** Skathi, with a campaign mark, so its own analytics can tell which link sent a visitor. */
export const skathi = (place: string): string =>
  `https://skathi.land/?utm_source=frameplayer&utm_medium=referral&utm_campaign=v2-landing&utm_content=${place}`
