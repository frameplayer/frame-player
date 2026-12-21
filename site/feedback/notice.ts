/**
 * The owner is told in Telegram that a report or an idea arrived, by a bot in
 * the owner's own chat. Pure but for {@link send}, so `feedback-notice.test.ts`
 * can hold what goes out.
 *
 * What goes: the kind, the version, the system, the id, and the beginning of
 * what the viewer wrote. What does not: the email (only that there is one) and
 * the issue report (only its size); both are read with `bun run feedback`.
 *
 * The viewer's words are anybody's text. They are sent as plain text (no
 * `parse_mode`), without a preview that would fetch a link in them, and without
 * the characters that hide or reorder text.
 */
export interface Notice {
  id: string
  kind: 'problem' | 'request'
  version: string
  os: string
  message: string
  hasEmail: boolean
  reportBytes: number
}

/** Of the viewer's words. Telegram takes 4096 in all. */
const MAX_WORDS = 1000

/** Line breaks stay, three in a row become two; every other control, format or unassigned character goes. */
function plain(text: string): string {
  return text
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/(?!\n)\p{C}/gu, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function noticeText(n: Notice, last = false): string {
  const words = [...plain(n.message)]
  const extras = [
    n.hasEmail ? 'left an email' : '',
    n.reportBytes > 0 ? `report ${Math.max(1, Math.round(n.reportBytes / 1024))} KB` : '',
  ].filter(Boolean)
  return [
    `${n.kind === 'problem' ? '🐞 Problem' : '💡 Idea'} ${n.id}`,
    [n.version, n.os, ...extras].join(' · '),
    '',
    words.length === 0 ? '(no words, the report alone)' : words.slice(0, MAX_WORDS).join('') + (words.length > MAX_WORDS ? '…' : ''),
    '',
    `bun run feedback get ${n.id}`,
    ...(last ? ['', 'The last notice today: the rest are in `bun run feedback list`.'] : []),
  ].join('\n')
}

/** Never throws, and logs a status alone: the address of a request to Telegram has the bot's token in it. */
export async function send(token: string, chat: string, text: string): Promise<void> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text, link_preview_options: { is_disabled: true } }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) console.error(`telegram: ${res.status}`)
  } catch {
    console.error('telegram: no answer')
  }
}
