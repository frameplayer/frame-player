// The archive: where it is, its answers, and a film of its as the player takes it.
export const ARCHIVE = 'http://localhost:47812';

export async function ask(path, method = 'GET') {
  const answer = await fetch(ARCHIVE + path, { method });
  if (!answer.ok) {
    // Every answer is read or let go of: the ones left unread are kept, and count against the plugin's memory.
    await answer.body?.cancel();
    throw new Error(`${answer.status} ${path}`);
  }
  return answer.json();
}

// The archive has no accounts, and a film has one number in it for everybody: the others of a room may ask for it.
export const play = ({ id, title }) => ({ key: id, title, url: `${ARCHIVE}/stream/${id}.mp4`, shareable: true });
