/**
 * Build the `/api/tracks/stream` URL for a song.
 *
 * Always pass the canonical fields when you have them: `title`, `artist`
 * and `d` (duration in seconds) let the resolver score YouTube results and
 * skip live versions, hour-long loops and unrelated uploads; `t` lets it
 * cache the chosen video per track. `q` alone still works, but the resolver
 * then has to guess.
 */
export function buildStreamUrl(s: {
  id?: string | null;
  title: string;
  artist: string;
  durationSec?: number | null;
}): string {
  const q = `${s.title} ${s.artist}`;
  const d = s.durationSec && s.durationSec > 30 ? Math.round(s.durationSec) : 0;
  return (
    `/api/tracks/stream?q=${encodeURIComponent(q)}` +
    (s.id ? `&t=${encodeURIComponent(s.id)}` : "") +
    `&title=${encodeURIComponent(s.title)}` +
    `&artist=${encodeURIComponent(s.artist)}` +
    (d ? `&d=${d}` : "")
  );
}
