/// Whether a remembered "title" is only mpv's stand-in for a link: the file name, which mpv answers as
/// `media-title` when the link has no title of its own.
///
/// The query is not compared (`sourceId` counts tracking queries as one link), but what follows the name must
/// look like one: "watch? A documentary" is a title, "watch?v=abc123&si=x" is not.
export function isStandInTitle(title: string, name: string | null | undefined): boolean {
  if (!name) return false;
  const base = name.split(/[?#]/)[0];
  if (!title.startsWith(base)) return false;
  const tail = title.slice(base.length);
  return tail === '' || /^(\?[^\s#=]*=[^\s#]*)?(#\S*)?$/.test(tail);
}
