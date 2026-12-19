const { resolveAudius } = require("./audius.cjs");

function trackMetadata(url) {
  const { searchParams } = new URL(url);
  const title = searchParams.get("title")?.trim();
  const artist = searchParams.get("artist")?.trim();
  const query = (title && artist ? `${title} ${artist}` : searchParams.get("q") ?? "").trim().slice(0, 250);
  return { title, artist, query, duration: Number(searchParams.get("d")) };
}

function installLocalAudio(browserSession, window, site) {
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
      task = resolveAudius(track).then((audio) => {
        if (!audio) throw new Error("No matching full-length Audius track.");
        return audio;
      });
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

module.exports = { installLocalAudio };
