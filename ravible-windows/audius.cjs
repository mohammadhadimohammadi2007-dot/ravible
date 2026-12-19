const audiusApi = "https://api.audius.co/v1";
const audiusHeaders = { "User-Agent": "Ravible/0.1 (https://calixam.ir)" };

function normalize(value) {
  return value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function audioFilename(title, extension) {
  const filename = title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 100);
  return `${filename}.${extension}`;
}

async function resolveAudius({ title, artist, query, duration }) {
  if (!query) return null;
  const requestedTitle = normalize(title ?? '');
  const requestedArtist = normalize(artist ?? '');
  const search = new URL(`${audiusApi}/tracks/search`);
  search.search = new URLSearchParams({ query, limit: "15" });
  const response = await fetch(search, { headers: audiusHeaders, signal: AbortSignal.timeout(6000) });
  if (!response.ok) return null;
  const { data } = await response.json();
  if (!Array.isArray(data)) return null;
  const match = data.find((track) => {
    if (!track.is_streamable || track.is_stream_gated || track.stream_conditions ||
        !/^[a-zA-Z0-9]+$/.test(track.id) || track.duration <= 30) return false;
    if (duration > 30 && Math.abs(track.duration - duration) > Math.max(12, duration * 0.1)) return false;
    if (typeof track.title !== 'string' || typeof track.user?.name !== 'string') return false;
    const candidate = normalize(track.title);
    const owner = normalize(track.user.name);
    if (!requestedTitle || !requestedArtist) return normalize(query) === `${candidate} ${owner}`;
    if (owner !== requestedArtist) return false;
    return candidate === requestedTitle || candidate === `${requestedArtist} ${requestedTitle}`;
  });
  if (!match) return null;
  const route = `${audiusApi}/tracks/${match.id}`;
  return {
    url: `${route}/stream`,
    downloadUrl: match.is_downloadable && !match.download_conditions ? `${route}/download` : null,
    filename: audioFilename(match.title, "mp3"),
    headers: audiusHeaders,
  };
}

module.exports = { resolveAudius };
