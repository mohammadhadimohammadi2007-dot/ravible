const { execFile } = require("node:child_process");
const { join } = require("node:path");
const { promisify } = require("node:util");

const execute = promisify(execFile);
const audioFormat = "bestaudio[protocol=https][ext=m4a]/bestaudio[protocol=https][ext=webm]";
const audiusApi = "https://api.audius.co/v1";
const audiusHeaders = { "User-Agent": "Ravible/0.1 (https://calixam.ir)" };

function trackMetadata(url) {
  const { searchParams } = new URL(url);
  const title = searchParams.get("title")?.trim();
  const artist = searchParams.get("artist")?.trim();
  const query = (title && artist ? `${title} ${artist}` : searchParams.get("q") ?? "").trim().slice(0, 250);
  return { title, artist, query, duration: Number(searchParams.get("d")) };
}

function normalize(value) {
  return value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function audioFilename(title, extension) {
  const filename = title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 100);
  return `${filename}.${extension}`;
}

async function resolveAudius({ title, artist, query, duration }) {
  if (!title || !artist) return null;
  const requestedTitle = normalize(title);
  const requestedArtist = normalize(artist);
  if (!requestedTitle || !requestedArtist) return null;
  const search = new URL(`${audiusApi}/tracks/search`);
  search.search = new URLSearchParams({ query, limit: "15" });
  const response = await fetch(search, { headers: audiusHeaders, signal: AbortSignal.timeout(6000) });
  if (!response.ok) return null;
  const { data } = await response.json();
  const match = data.find((track) => {
    if (!track.is_streamable || track.is_stream_gated || track.stream_conditions ||
        !/^[a-zA-Z0-9]+$/.test(track.id) || track.duration <= 30) return false;
    if (duration > 30 && Math.abs(track.duration - duration) > Math.max(12, duration * 0.1)) return false;
    if (normalize(track.user.name) !== requestedArtist) return false;
    const candidate = normalize(track.title);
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

async function resolveYouTube({ query, duration }, userAgent) {
  const { stdout } = await execute(join(__dirname, "yt-dlp.exe"), [
    "--ignore-config", "--no-playlist", "--no-warnings", "--skip-download",
    "--socket-timeout", "8", "--retries", "0", "--extractor-retries", "0",
    "--js-runtimes", `deno:${join(__dirname, "deno.exe")}`,
    "--user-agent", userAgent, "--format", audioFormat,
    "--dump-json", "--", `ytsearch1:${query}`,
  ], { windowsHide: true, timeout: 20000, maxBuffer: 4 * 1024 * 1024 });
  const result = JSON.parse(stdout);
  if (!Number.isFinite(result.duration) || result.duration <= 31 ||
      (duration > 31 && result.duration < duration - Math.max(12, duration * 0.1))) {
    throw new Error("YouTube did not return a full-length audio source.");
  }
  const media = new URL(result.url);
  if (media.protocol !== "https:" || !media.hostname.endsWith(".googlevideo.com") ||
      media.username || media.password || media.port) {
    throw new Error("Unrecognized YouTube audio host.");
  }
  return {
    url: media.href,
    downloadUrl: media.href,
    filename: audioFilename(result.title || query, result.ext === "webm" ? "webm" : "m4a"),
  };
}

async function resolveAudio(track, userAgent) {
  const source = await resolveAudius(track).catch(() => null);
  return source ?? resolveYouTube(track, userAgent);
}

function installLocalAudio(browserSession, window, site, userAgent) {
  let current;
  let latestRequest;
  let recent;
  const pending = new Map();
  browserSession.webRequest.onBeforeRequest({ urls: [`${site}/api/tracks/stream*`] }, (request, callback) => {
    if (new URL(request.url).pathname !== "/api/tracks/stream") return callback({});
    if (new URL(request.url).searchParams.get("warm") === "1") return callback({ cancel: true });
    if (request.resourceType !== "media" || request.webContentsId !== window.webContents.id) return callback({});

    current = undefined;
    latestRequest = request.id;
    const track = trackMetadata(request.url);
    if (!track.query) return callback({ cancel: true });
    const key = JSON.stringify(track);
    let task = recent?.key === key && recent.expires > Date.now()
      ? Promise.resolve(recent.audio) : pending.get(key);
    if (!task) {
      if (pending.size >= 3) return callback({ cancel: true });
      task = resolveAudio(track, userAgent);
      pending.set(key, task);
      task.finally(() => pending.delete(key)).catch(() => {});
    }
    task.then(
      (audio) => {
        if (latestRequest === request.id) {
          current = audio;
          recent = { key, audio, expires: Date.now() + 120000 };
        }
        callback({ redirectURL: audio.url });
      },
      () => callback({ cancel: true }),
    );
  });
  return () => current;
}

module.exports = { installLocalAudio, resolveAudio };
