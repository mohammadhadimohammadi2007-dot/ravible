"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { usePlayer } from "@/lib/store";
import { useSession } from "@/components/session-provider";

/**
 * Singleton HTML5 audio element with graceful fallback.
 *
 * Order of attempts per track:
 *   1. `streamUrl` — hits `/api/tracks/stream`, which resolves the full-length
 *      YouTube CDN URL through yt-dlp. Best quality, full duration. Can fail
 *      on guest users (401), geo-blocked videos, or when the resolver quota
 *      is exhausted.
 *   2. `previewUrl` — iTunes 30-second preview. Always reachable, always
 *      plays. Second-class ("only 30 s") but MUCH better than silence.
 *   3. Give up — flip isPlaying off and drop the spinner.
 *
 * Design notes:
 *   • The active source ID lives in useState (not a ref) so the play/pause
 *     effect re-runs when we swap sources — otherwise a fallback would load
 *     the new URL but never call .play() on it and the audio would sit idle.
 *   • Buffering events (`waiting`, `stalled`, `playing`, `canplay`, `pause`)
 *     drive the store's isLoading flag, which powers the spinner ring.
 *   • The `error` handler here is the ONLY place that swaps to the preview.
 *     Never call setSrc/load from elsewhere.
 */
/** How many upcoming tracks to resolve ahead of the one playing. */
const PREWARM_COUNT = 3;

/**
 * Shape of the native `BackgroundAudio` plugin, present only inside the
 * Capacitor Android shell (injected on `window.Capacitor`). Typed narrowly so
 * the web build stays `any`-free while the calls are feature-detected.
 */
type NativeBgAudio = {
  update?: (o: {
    title: string;
    artist: string;
    artwork: string;
    playing: boolean;
    trackId?: string;
    /** Absolute stream URL — lets the app keep playing natively after it's closed. */
    streamUrl?: string;
    /** Seconds. Anchor for the notification seek bar (the OS extrapolates). */
    position?: number;
    duration?: number;
  }) => void;
  stop?: () => void;
  /** Older app builds lack this; resolves `{active:false}` when nothing native plays. */
  takeOver?: () => Promise<{ active: boolean; trackId?: string; position?: number; playing?: boolean }>;
  addListener?: (
    ev: string,
    cb: (e: { action: string; position?: number }) => void,
  ) => { remove?: () => void } | Promise<{ remove?: () => void }>;
};
type CapGlobal = {
  isNativePlatform?: () => boolean;
  Plugins?: { BackgroundAudio?: NativeBgAudio };
};

/**
 * Feature flag: single continuous source instead of the preview-first swap.
 *
 * When `true`, the audio element points straight at `/api/tracks/stream`
 * (a clean full request) and lets the SERVER's hybrid path deliver instant
 * first bytes (Innertube) stitched to the yt-dlp tail as ONE response — no
 * 30-second preview, no mid-song `src` swap, no seek, so the seam that the
 * swap produced disappears. iTunes preview stays only as an emergency
 * fallback via the existing onError ladder.
 *
 * Defaults OFF so a deploy changes nothing until we flip it and confirm
 * `Trace.firstByte` p95 hasn't regressed. Set
 * `NEXT_PUBLIC_TANDEM_SINGLE_SOURCE=true` (build-time) to activate.
 */
const SINGLE_SOURCE = process.env.NEXT_PUBLIC_TANDEM_SINGLE_SOURCE === "true";

export function AudioEngine() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  // Hidden second `<audio>` used purely to pre-buffer the next queue track.
  // The existing `warmTargets` prewarm hits `/api/tracks/stream` with
  // `Range: bytes=0-0`, which populates the SERVER's URL cache (so the next
  // resolve is instant) but doesn't cause the server disk cache to fill —
  // that only happens when a client actually drains bytes. Without the disk
  // file, the moment `onEnded` swaps the primary element's src to the next
  // URL, we pay 300 ms of "yt-dlp URL cache hit + fresh CDN GET + browser
  // buffer" before playback resumes. On mobile that's inside the window a
  // freshly-loaded audio element is allowed to auto-play; on cold networks
  // it goes wide and the queue stalls mid-list — exactly what the listener
  // report described. Letting a hidden element drain the next track (via
  // `preload="auto"` and by feeding it a real src) makes the SERVER commit
  // that file to disk. When onEnded then points the primary at the same
  // URL, the server response is a `disk_cache` hit at ~10 ms and playback
  // resumes gaplessly.
  const preloadRef = useRef<HTMLAudioElement | null>(null);
  // Third hidden element used ONLY during preview-first playback to warm
  // the browser's HTTP cache with the current track's stream URL. Both
  // this and audioRef point at the SAME URL at swap time, so the browser
  // reuses the buffered response body and canplay fires nearly instantly
  // — the visible gap between preview end and stream start drops from
  // ~500 ms (fresh network fetch after src change) to ~50-100 ms (cache
  // read + audio decoder init).
  const streamAheadRef = useRef<HTMLAudioElement | null>(null);
  const { user } = useSession();
  const currentTrack = usePlayer((s) => s.tracks[s.currentId]);
  const refillIfLow = usePlayer((s) => s.refillIfLow);
  const rawStreamUrl = currentTrack?.streamUrl;
  const previewUrl = currentTrack?.previewUrl ?? null;
  const currentTrackId = currentTrack?.id;
  // The single track most likely to be played next. Non-shuffle: exactly
  // `queueIds[0]`. Shuffle: `next()` picks a random index from queueIds,
  // but the first slot is still the most probable single candidate — if
  // queue is only 1 track it's a certainty, and even at 10 items it's the
  // right guess ~10% of the time and every other shuffle pick lands with
  // its URL cache already warm from the byte-0 prewarm below.
  // Encoded triple for the next-most-likely queue track — preloadRef uses
  // this to build the preview-fast URL and pull bytes into the browser
  // HTTP cache. When the current track ends, onEnded hops el.src to the
  // exact same preview-fast URL and it comes back as a cache read (~50 ms).
  const nextTrackFastKey = usePlayer((s) => {
    // In shuffle, next() plays the pre-committed shuffleNextId — warm THAT,
    // not queueIds[0] (which shuffle rarely reaches). Non-shuffle: queueIds[0].
    const id =
      s.shuffle && s.shuffleNextId && s.queueIds.includes(s.shuffleNextId)
        ? s.shuffleNextId
        : s.queueIds[0];
    if (!id) return null;
    const t = s.tracks[id];
    if (!t?.streamUrl) return null;
    return `${t.id}|${t.title}|${t.artist}`;
  });

  // The next few tracks to warm, not just one. A cold resolve costs ~8 s on
  // the server (yt-dlp through the offshore gateway), so a single-track
  // lookahead only covers the listener who never skips. Warming a short
  // window means the usual "play, skip, skip" still lands on prepared URLs.
  // Joined into a string so the effect below has a stable primitive dep.
  const warmTargets = usePlayer((s) => {
    // Order the lookahead so shuffle warms the track it will actually pick
    // next (shuffleNextId), then the rest of the queue.
    const upcoming =
      s.shuffle && s.shuffleNextId && s.queueIds.includes(s.shuffleNextId)
        ? [s.shuffleNextId, ...s.queueIds.filter((x) => x !== s.shuffleNextId)]
        : s.queueIds;
    const out: string[] = [];
    for (const id of upcoming.slice(0, PREWARM_COUNT)) {
      const u = s.tracks[id]?.streamUrl;
      if (u) out.push(u);
    }
    if (out.length === 0) {
      const ids = Object.keys(s.tracks);
      const idx = ids.indexOf(s.currentId);
      for (let i = 1; i <= PREWARM_COUNT && ids.length > 1; i++) {
        const u = s.tracks[ids[(idx + i) % ids.length]]?.streamUrl;
        if (u) out.push(u);
      }
    }
    return out.join("\n");
  });

  // Same PREWARM_COUNT targets, but keyed on `id|title|artist` so the
  // effect below can build the preview-fast URLs. Newline-separated for
  // a stable primitive dep.
  const previewFastTargets = usePlayer((s) => {
    const rows: string[] = [];
    const pushId = (id: string) => {
      const t = s.tracks[id];
      if (!t?.streamUrl) return;
      rows.push(`${t.id}|${t.title}|${t.artist}`);
    };
    const upcoming =
      s.shuffle && s.shuffleNextId && s.queueIds.includes(s.shuffleNextId)
        ? [s.shuffleNextId, ...s.queueIds.filter((x) => x !== s.shuffleNextId)]
        : s.queueIds;
    for (const id of upcoming.slice(0, PREWARM_COUNT)) pushId(id);
    if (rows.length === 0) {
      const ids = Object.keys(s.tracks);
      const idx = ids.indexOf(s.currentId);
      for (let i = 1; i <= PREWARM_COUNT && ids.length > 1; i++) {
        pushId(ids[(idx + i) % ids.length]);
      }
    }
    return rows.join("\n");
  });

  const streamUrl = useMemo(() => {
    if (!rawStreamUrl) return undefined;
    const pref = user?.preferredQuality ?? "high";
    const quality =
      pref === "auto" ? (isCellular() ? "low" : "high") : pref;
    const sep = rawStreamUrl.includes("?") ? "&" : "?";
    return `${rawStreamUrl}${sep}quality=${quality}`;
  }, [rawStreamUrl, user?.preferredQuality]);

  const isPlaying = usePlayer((s) => s.isPlaying);
  const volume = usePlayer((s) => s.volume);
  const seekNonce = usePlayer((s) => s.seekNonce);
  const syncProgress = usePlayer((s) => s.syncProgress);
  const loopMode = usePlayer((s) => s.loopMode);
  const pause = usePlayer((s) => s.pause);
  const setLoading = usePlayer((s) => s.setLoading);

  // The URL currently mounted on <audio>. State — not ref — so a fallback
  // swap re-triggers the play effect below.
  const [activeSrc, setActiveSrc] = useState<string | null>(null);
  // Stages:
  //   "primary"       — playing streamUrl directly (no preview available)
  //   "preview"       — fell back to preview after stream failed (last-resort)
  //   "preview-first" — playing preview UP FRONT while the stream URL warms
  //                     server-side; onEnded swaps to stream and seeks to 30s
  //   "none"          — nothing to play
  const stageRef = useRef<"primary" | "preview" | "preview-first" | "none">("none");
  const lastTrackIdRef = useRef<string | undefined>(undefined);
  // Where the preview ended in seconds — used as the seek target when we swap
  // the src to streamUrl after preview ended. iTunes previews are ~30 s.
  const swapAtRef = useRef<number>(30);
  // Detected leading silence on the resolved YouTube upload, in seconds.
  // Populated from the X-Ravible-Intro-Offset-Ms response header on the
  // preview-first warm fetch. Added to the swap seek so the swap lands on
  // the same audio position instead of dropping into another N seconds of
  // silence on the stream side.
  const introOffsetRef = useRef<number>(0);

  // Track change → reset stage and pick the initial URL.
  useEffect(() => {
    if (lastTrackIdRef.current === currentTrackId) return;
    lastTrackIdRef.current = currentTrackId;
    // Preview-first: if BOTH URLs exist, start preview immediately — it's
    // 30 s of the actual song, no waiting on yt-dlp. Fire a background
    // Range: bytes=0-0 fetch on the stream URL so the server resolves +
    // caches it while preview plays; by the time preview ends, the server
    // is warm and the src swap resumes from second 30 with no lag.
    // Preview-first via Innertube: /api/tracks/preview-fast streams the
    // first ~512 KB of the SAME YouTube upload the real stream will play
    // — via IOS Innertube, first byte in ~500 ms. Guaranteed to be
    // second 0 of the actual audio (with any intro silence trimmed off
    // via X-Ravible-Intro-Offset-Ms), so the swap at second 30 is frame-
    // aligned with the stream. If preview-fast 404/503s (no match yet,
    // Innertube throttled), onError falls back to iTunes previewUrl and
    // then straight to primary.
    if (SINGLE_SOURCE && streamUrl) {
      // Single continuous source: mount the real stream directly. The server
      // hybrid delivers instant first bytes (Innertube) then the yt-dlp tail
      // in one response — no preview, no swap, no seam. onError still steps
      // down to the iTunes preview if the stream itself fails to start.
      stageRef.current = "primary";
      setActiveSrc(streamUrl);
    } else if (streamUrl && currentTrack) {
      stageRef.current = "preview-first";
      swapAtRef.current = 30;
      introOffsetRef.current = 0;
      // Kick off the REAL stream resolve on the server immediately. Without
      // this the yt-dlp cold spawn (~5-6 s) doesn't start until preview
      // ends, and the swap-on-ended handler used to time out at 15 s and
      // skip to the next track. Firing a Range 0-0 warm here puts the URL
      // in Redis by the time the client swaps its src to the stream.
      try {
        fetch(streamUrl, {
          headers: { Range: "bytes=0-0" },
          credentials: "include",
        }).catch(() => {});
      } catch {
        /* best-effort */
      }
      // Pass title+artist+quality so the endpoint's disk-cache fast path
      // can compute the same hashKey the stream endpoint uses. When the
      // track is already on disk (any previous play), preview-fast serves
      // the first 512 KB from local file at ~5 ms first byte.
      const pref = user?.preferredQuality ?? "high";
      const q = pref === "auto" ? (isCellular() ? "low" : "high") : pref;
      const fastUrl =
        `/api/tracks/preview-fast?t=${encodeURIComponent(currentTrack.id)}` +
        `&title=${encodeURIComponent(currentTrack.title)}` +
        `&artist=${encodeURIComponent(currentTrack.artist)}` +
        `&q=${q}`;
      // Parallel HEAD-style probe to capture the intro-offset header; the
      // audio element opens its own request in parallel so this fetch
      // exists purely for its response headers. We cancel the body
      // immediately.
      const currentId = currentTrackId;
      fetch(fastUrl, { credentials: "include" })
        .then((r) => {
          if (lastTrackIdRef.current !== currentId) return;
          if (!r.ok) return;
          const raw = r.headers.get("X-Ravible-Intro-Offset-Ms");
          const ms = raw ? Number(raw) : 0;
          if (Number.isFinite(ms) && ms > 0) introOffsetRef.current = ms / 1000;
          r.body?.cancel().catch(() => 0);
        })
        .catch(() => {});
      setActiveSrc(fastUrl);
    } else if (streamUrl && previewUrl) {
      stageRef.current = "preview-first";
      swapAtRef.current = 30;
      introOffsetRef.current = 0;
      setActiveSrc(previewUrl);
      try {
        // credentials so the auth cookie rides along — the stream endpoint
        // returns 401 for guests on a cache-miss, and we want the warm hit.
        // Read X-Ravible-Intro-Offset-Ms so the eventual preview→stream swap
        // seeks past any leading silence on the YouTube upload.
        fetch(streamUrl, {
          headers: { Range: "bytes=0-0" },
          credentials: "include",
        })
          .then((res) => {
            const raw = res.headers.get("X-Ravible-Intro-Offset-Ms");
            const ms = raw ? Number(raw) : 0;
            if (Number.isFinite(ms) && ms > 0) {
              introOffsetRef.current = ms / 1000;
            }
          })
          .catch(() => {});
      } catch {
        /* best-effort */
      }
    } else if (streamUrl) {
      stageRef.current = "primary";
      setActiveSrc(streamUrl);
    } else if (previewUrl) {
      stageRef.current = "preview";
      setActiveSrc(previewUrl);
    } else {
      stageRef.current = "none";
      setActiveSrc(null);
    }
  }, [currentTrackId, streamUrl, previewUrl]);

  // The primary URL can change WITHOUT a track change (user toggles quality
  // mid-play). Follow it — but only if we haven't already fallen back to
  // preview for this track, so a quality flip doesn't reset a recovering track.
  useEffect(() => {
    if (stageRef.current !== "primary") return;
    if (!streamUrl) return;
    if (activeSrc === streamUrl) return;
    setActiveSrc(streamUrl);
  }, [streamUrl, activeSrc]);

  // Mount activeSrc onto the <audio> element and start loading.
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (!activeSrc) {
      el.removeAttribute("src");
      el.load();
      setLoading(false);
      return;
    }
    const target = resolveAbsolute(activeSrc);
    if (el.src === target) return;
    el.src = activeSrc;
    el.load();
    setLoading(true);
  }, [activeSrc, setLoading]);

  // Buffering signal → store. `waiting`/`stalled` mean we're waiting for
  // bytes; `playing`/`canplay` mean we're ready; `pause` mirrors an idle
  // element. `error` triggers the preview fallback if the primary just
  // failed; otherwise it stops playback so the UI doesn't hang.
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    const startLoad = () => setLoading(true);
    const stopLoad = () => setLoading(false);
    const onError = () => {
      const code = el.error?.code;
      const currentSrc = el.currentSrc;
      console.warn(`[AudioEngine] error stage=${stageRef.current} code=${code} src=${currentSrc.slice(0, 80)}`);
      // preview-fast source failed → step down through the preview chain:
      // iTunes previewUrl → straight to stream.
      if (
        stageRef.current === "preview-first" &&
        currentSrc.includes("/api/tracks/preview-fast")
      ) {
        if (previewUrl) {
          setActiveSrc(previewUrl);
          return;
        }
        if (streamUrl) {
          stageRef.current = "primary";
          setActiveSrc(streamUrl);
          return;
        }
      }
      // Preview-first (iTunes preview) failed to load → jump to the real
      // stream immediately (don't just show silence and wait for the
      // preview to "end" — it never will).
      if (stageRef.current === "preview-first" && streamUrl) {
        stageRef.current = "primary";
        setActiveSrc(streamUrl);
        return;
      }
      if (stageRef.current === "primary" && previewUrl) {
        stageRef.current = "preview";
        setActiveSrc(previewUrl); // src effect + play effect pick it up
        return;
      }
      setLoading(false);
      pause();
    };
    // Once the audio's own metadata is loaded, the element's `duration`
    // is the AUTHORITATIVE playback length — it beats iTunes' catalog
    // value, which is what shipped the "2:01 / 1:45" progress-bar
    // overshoot. Push it into the store's Song record so the mini-
    // player, now-playing sheet, queue panel, and room view all render
    // the real length.
    const onLoadedMetadata = () => {
      const d = el.duration;
      if (!Number.isFinite(d) || d <= 0) return;
      // During "preview-first" the element holds the 30-second iTunes
      // preview — its duration is not the song's real length. Overwriting
      // resolvedDurationSec here would make the progress bar display
      // "0:12 / 0:30" for a three-minute track, then jump when the swap
      // to stream lands. Skip; the canonical durationSec from the track
      // record is what the UI should show until stream loadedmetadata
      // reports the true length.
      if (stageRef.current === "preview-first") return;
      const store = usePlayer.getState();
      const cur = store.currentId ? store.tracks[store.currentId] : null;
      if (!cur) return;
      const seconds = Math.round(d);
      const serverHint = Number(el.getAttribute("data-ravible-duration") ?? "0");
      const chosen = seconds > 0 ? seconds : serverHint;
      if (!chosen || chosen === cur.resolvedDurationSec) return;
      usePlayer.setState({
        tracks: { ...store.tracks, [cur.id]: { ...cur, resolvedDurationSec: chosen } },
      });
    };
    el.addEventListener("loadstart", startLoad);
    el.addEventListener("waiting", startLoad);
    el.addEventListener("stalled", startLoad);
    el.addEventListener("playing", stopLoad);
    el.addEventListener("canplay", stopLoad);
    el.addEventListener("pause", stopLoad);
    el.addEventListener("error", onError);
    el.addEventListener("loadedmetadata", onLoadedMetadata);
    el.addEventListener("durationchange", onLoadedMetadata);
    return () => {
      el.removeEventListener("loadstart", startLoad);
      el.removeEventListener("waiting", startLoad);
      el.removeEventListener("stalled", startLoad);
      el.removeEventListener("playing", stopLoad);
      el.removeEventListener("canplay", stopLoad);
      el.removeEventListener("pause", stopLoad);
      el.removeEventListener("error", onError);
      el.removeEventListener("loadedmetadata", onLoadedMetadata);
      el.removeEventListener("durationchange", onLoadedMetadata);
    };
  }, [previewUrl, setLoading, pause]);

  // Play / pause based on store. Depends on activeSrc so a fallback swap
  // kicks .play() on the new source automatically.
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (!activeSrc) return;
    if (isPlaying) {
      el.play().catch(() => {
        // Autoplay blocked, or the newly-swapped src rejected. Either way,
        // let the error handler decide what to do next; if it's a real load
        // failure that will fire `error` and trigger fallback / give-up.
        console.warn("[AudioEngine] play() rejected");
      });
    } else {
      el.pause();
    }
  }, [isPlaying, activeSrc]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = Math.max(0, Math.min(1, volume));
  }, [volume]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.loop = loopMode;
  }, [loopMode]);

  // Endless radio: whenever the current track changes (any path — click,
  // auto-advance, prev), top the queue up in the background if it's running
  // low. refillIfLow no-ops when autoplay is off or the queue is long enough,
  // so this is safe to fire on every change.
  useEffect(() => {
    refillIfLow();
  }, [currentTrackId, refillIfLow]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    const onTimeUpdate = () => {
      const prev = usePlayer.getState().progressSec;
      if (Math.abs(el.currentTime - prev) >= 0.25) syncProgress(el.currentTime);
    };
    // Advance to the next track, and — CRUCIALLY — hop the audio element
    // to the new source RIGHT HERE, not via React effects. When the tab
    // is backgrounded (phone screen off, user in another app), mobile
    // browsers throttle React re-renders and useEffect scheduling to
    // once every few seconds or pause them until foreground. The `ended`
    // event itself still fires, but the "load next src + call play()"
    // chain that normally happens through effects doesn't run in time.
    // Directly manipulating `el` here keeps the audio element continuously
    // active, which is what Safari/Chrome need to grant the follow-up
    // `play()` call the same background-audio privileges the previous
    // track was enjoying. The store update still happens, so UI and
    // media-session metadata catch up as soon as the tab wakes.
    const onEnded = () => {
      // Preview-first swap: the 30-second iTunes preview just ended and
      // the REAL stream is standing by (warmed by the fire-and-forget
      // fetch we sent on track-change). Point the element at the stream
      // URL, seek to where the preview left off (30 s), and resume.
      // Never call next() here — this is a mid-track swap, not the end
      // of the actual song.
      if (stageRef.current === "preview-first" && streamUrl) {
        stageRef.current = "primary";
        // Use the ACTUAL preview position at swap time, not a hardcoded
        // 30 s. Preview-fast delivers 512 KB of low-bitrate audio, which
        // is ~65 s at ~64 kbps — if we swap the stream to second 30 while
        // the preview reached 65, the listener hears seconds 30-65 twice.
        // el.currentTime is the trustworthy source of "where the preview
        // ended in song time" because preview-fast is trimmed past intro
        // silence (starts at song second 0). Fall back to swapAtRef only
        // if the browser lost track of currentTime (rare).
        const previewProgress = Number.isFinite(el.currentTime) && el.currentTime > 0
          ? el.currentTime
          : swapAtRef.current;
        const seekTo = previewProgress + (introOffsetRef.current || 0);
        const target = streamUrl;
        // Wait for canplay before seeking — Chrome/Safari sometimes refuse
        // to seek on an element whose readyState is still HAVE_NOTHING.
        const onCanPlay = () => {
          el.removeEventListener("canplay", onCanPlay);
          try {
            if (Number.isFinite(el.duration) && el.duration > 0) {
              el.currentTime = Math.min(seekTo, el.duration - 0.1);
            } else {
              el.currentTime = seekTo;
            }
          } catch {
            /* browser may reject seek before duration is known */
          }
          el.play().catch(() => {});
        };
        el.addEventListener("canplay", onCanPlay);
        el.src = target;
        el.load();
        // Never advance to the next track just because the swap is slow.
        // yt-dlp cold-spawn on this VPS is 5-6 s, streaming after that,
        // so a strict 15 s deadline used to skip perfectly-loading tracks.
        // Now we simply keep the loading spinner up until canplay lands
        // (which the audio-error path already handles if the stream is
        // genuinely broken). The user can hit next manually if they don't
        // want to wait.
        return;
      }
      const before = usePlayer.getState();
      before.next();
      const after = usePlayer.getState();
      if (after.currentId === before.currentId) return; // queue empty, autoplay pending or off
      if (!after.isPlaying) return; // store decided we should stop
      const t = after.tracks[after.currentId];
      if (!t) return;
      const pref = user?.preferredQuality ?? "high";
      const quality = pref === "auto" ? (isCellular() ? "low" : "high") : pref;
      // Feed the auto-advance through the SAME preview-first flow the
      // React effect uses on a manual click. preview-fast bytes were
      // already pre-buffered on preloadRef, so hopping el.src to the
      // preview-fast URL here is essentially a cache read: audio resumes
      // in ~50 ms and the swap-on-ended handler will run again at the
      // end of the preview to hand off to the real stream.
      if (SINGLE_SOURCE && t.streamUrl) {
        // Single-source auto-advance: point straight at the next track's
        // stream (server hybrid gives instant first bytes). We still drive
        // el directly here — not via React effects — so a backgrounded
        // mobile tab keeps its background-audio privilege across the hop.
        stageRef.current = "primary";
        const sep = t.streamUrl.includes("?") ? "&" : "?";
        el.src = `${t.streamUrl}${sep}quality=${quality}`;
        el.play().catch(() => {});
        return;
      }
      if (t.streamUrl) {
        stageRef.current = "preview-first";
        swapAtRef.current = 30;
        introOffsetRef.current = 0;
        const fastUrl =
          `/api/tracks/preview-fast?t=${encodeURIComponent(t.id)}` +
          `&title=${encodeURIComponent(t.title)}` +
          `&artist=${encodeURIComponent(t.artist)}` +
          `&q=${quality}`;
        // Fire the stream warm-up so yt-dlp is already resolving by the
        // time the swap fires ~30 s later — same pattern as the click
        // path in the track-change effect.
        try {
          fetch(t.streamUrl, { headers: { Range: "bytes=0-0" }, credentials: "include" }).catch(() => {});
        } catch { /* best-effort */ }
        // Warm the intro-offset header for this new track too.
        fetch(fastUrl, { credentials: "include" })
          .then((r) => {
            if (!r.ok) return;
            const raw = r.headers.get("X-Ravible-Intro-Offset-Ms");
            const ms = raw ? Number(raw) : 0;
            if (Number.isFinite(ms) && ms > 0) introOffsetRef.current = ms / 1000;
            r.body?.cancel().catch(() => 0);
          })
          .catch(() => {});
        el.src = fastUrl;
        el.play().catch(() => {});
        return;
      }
      // No streamUrl (radio, preview-only track): fall back to whatever
      // raw URL the track carries.
      const raw = t.previewUrl;
      if (!raw) return;
      el.src = raw;
      el.play().catch(() => {});
    };
    el.addEventListener("timeupdate", onTimeUpdate);
    el.addEventListener("ended", onEnded);
    return () => {
      el.removeEventListener("timeupdate", onTimeUpdate);
      el.removeEventListener("ended", onEnded);
    };
  }, [syncProgress, user?.preferredQuality, streamUrl]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el || seekNonce === 0) return;
    const target = usePlayer.getState().progressSec;

    // Seek DURING preview-first: the preview source doesn't support
    // arbitrary Range requests, so a scrub can't be served from it.
    // Swap to the real stream immediately, seek there. The user pays
    // whatever load time the stream needs (their choice — they scrubbed);
    // meanwhile playback goes silent until canplay, matching every other
    // audio site's scrub-on-cold-buffer behaviour.
    if (stageRef.current === "preview-first" && streamUrl) {
      stageRef.current = "primary";
      const seekTo = target + (introOffsetRef.current || 0);
      const onCan = () => {
        el.removeEventListener("canplay", onCan);
        try {
          if (Number.isFinite(el.duration) && el.duration > 0) {
            el.currentTime = Math.min(seekTo, el.duration - 0.1);
          } else {
            el.currentTime = seekTo;
          }
        } catch {
          /* browser rejected seek before duration known */
        }
        if (usePlayer.getState().isPlaying) el.play().catch(() => {});
      };
      el.pause();
      el.addEventListener("canplay", onCan);
      el.src = streamUrl;
      el.load();
      return;
    }

    if (!Number.isFinite(el.duration) || el.duration <= 0) return;
    if (Math.abs(el.currentTime - target) > 0.25) {
      el.currentTime = Math.min(target, Math.max(0, el.duration - 0.1));
    }
  }, [seekNonce, streamUrl]);

  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    if (!currentTrack) {
      navigator.mediaSession.metadata = null;
      return;
    }
    const artworkUrl = currentTrack.artworkUrl;
    const artwork = artworkUrl
      ? [
          { src: artworkUrl, sizes: "96x96", type: "image/jpeg" },
          { src: artworkUrl, sizes: "256x256", type: "image/jpeg" },
          { src: artworkUrl, sizes: "512x512", type: "image/jpeg" },
        ]
      : undefined;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: currentTrack.title,
      artist: currentTrack.artist,
      album: currentTrack.album || undefined,
      artwork,
    });
    navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused";
  }, [currentTrack, isPlaying]);

  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    const store = usePlayer.getState;
    const bind = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {}
    };
    bind("play", () => {
      const el = audioRef.current;
      if (el) el.play().catch(() => {});
      store().play();
    });
    bind("pause", () => {
      const el = audioRef.current;
      if (el) el.pause();
      store().pause();
    });
    bind("nexttrack", () => store().next());
    bind("previoustrack", () => store().prev());
    bind("seekto", (details) => {
      const el = audioRef.current;
      if (el && typeof details.seekTime === "number") {
        el.currentTime = details.seekTime;
      }
    });
    bind("seekforward", (details) => {
      const el = audioRef.current;
      if (el) el.currentTime = Math.min(el.duration || Infinity, el.currentTime + (details.seekOffset ?? 10));
    });
    bind("seekbackward", (details) => {
      const el = audioRef.current;
      if (el) el.currentTime = Math.max(0, el.currentTime - (details.seekOffset ?? 10));
    });
    return () => {
      (["play", "pause", "nexttrack", "previoustrack", "seekto", "seekforward", "seekbackward"] as MediaSessionAction[]).forEach((a) => bind(a, null));
    };
  }, []);

  // ── Native (Capacitor) background audio ──────────────────────────────
  // In the Android app the page runs inside a WebView, whose `navigator
  // .mediaSession` is NOT surfaced to the OS. The BackgroundAudio plugin
  // (native foreground service + MediaSession) fills that gap: we push the
  // current track + play-state to it so the notification / lock-screen
  // controls appear and audio survives backgrounding, and it pushes control
  // taps back to us. Every line here no-ops in a normal browser (guarded on
  // `Capacitor.isNativePlatform()`), so it never touches the website build.
  // Re-sent on every discontinuity — track change, play/pause, seek, and the
  // element's `playing` event (buffering over) — so the notification seek bar
  // stays anchored; between those the OS extrapolates on its own.
  //
  // Nothing is pushed until (a) the native-handoff check below has finished —
  // the first push would otherwise stop the native player before we read its
  // position — and (b) something has actually played this session, so an
  // idle page doesn't post a notification for a song nobody started.
  const nativeReadyRef = useRef(false);
  const playedOnceRef = useRef(false);
  const pushNativeRef = useRef<() => void>(() => {});
  // Latest-closure ref, refreshed after every render (never during render).
  useEffect(() => {
    pushNativeRef.current = pushNative;
  });
  const pushNative = () => {
    const cap = (window as unknown as { Capacitor?: CapGlobal }).Capacitor;
    const plugin = cap?.isNativePlatform?.() ? cap.Plugins?.BackgroundAudio : null;
    if (!plugin || !nativeReadyRef.current || !playedOnceRef.current) return;
    if (!currentTrack) {
      plugin.stop?.();
      return;
    }
    const duration = currentTrack.resolvedDurationSec || currentTrack.durationSec || 0;
    plugin.update?.({
      title: currentTrack.title,
      artist: currentTrack.artist,
      artwork: currentTrack.artworkUrl ?? "",
      playing: isPlaying,
      trackId: currentTrack.id,
      streamUrl: streamUrl ? new URL(streamUrl, window.location.origin).href : "",
      position: Math.max(0, usePlayer.getState().progressSec),
      duration: duration > 0 ? duration : undefined,
    });
  };
  useEffect(() => {
    if (isPlaying) playedOnceRef.current = true;
    pushNativeRef.current();
  }, [currentTrack, isPlaying, seekNonce, streamUrl]);

  // Native handoff — once per page load. In the Android app the last track may
  // still be playing natively (the app was swiped away, or resumed from a
  // headset button / the quick-settings media card). Stop that and remember
  // where it was; the restore effect below continues from that exact second.
  type NativeHandoff = { active: boolean; trackId?: string; position?: number; playing?: boolean };
  // Declared before the restore effect, so it has run by the time that reads it.
  const handoffRef = useRef<Promise<NativeHandoff> | null>(null);
  useEffect(() => {
    const cap = (window as unknown as { Capacitor?: CapGlobal }).Capacitor;
    const native = cap?.isNativePlatform?.() ? cap.Plugins?.BackgroundAudio : null;
    handoffRef.current = native?.takeOver
      ? native.takeOver().catch((): NativeHandoff => ({ active: false }))
      : Promise.resolve<NativeHandoff>({ active: false });
    handoffRef.current.then(() => {
      nativeReadyRef.current = true;
      pushNativeRef.current();
    });
  }, []);
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    const onPlaying = () => pushNativeRef.current();
    el.addEventListener("playing", onPlaying);
    return () => el.removeEventListener("playing", onPlaying);
  }, []);

  useEffect(() => {
    const cap = (window as unknown as { Capacitor?: CapGlobal }).Capacitor;
    const plugin = cap?.isNativePlatform?.() ? cap.Plugins?.BackgroundAudio : null;
    if (!plugin?.addListener) return;
    const store = usePlayer.getState;
    const handlePromise = Promise.resolve(
      plugin.addListener("controlAction", (e: { action: string; position?: number }) => {
        const el = audioRef.current;
        switch (e.action) {
          case "seek":
            if (typeof e.position === "number") store().seek(e.position);
            break;
          case "play":
            if (el) el.play().catch(() => {});
            store().play();
            break;
          case "pause":
            if (el) el.pause();
            store().pause();
            break;
          case "next":
            store().next();
            break;
          case "prev":
            store().prev();
            break;
          case "stop":
            if (el) el.pause();
            store().pause();
            break;
        }
      }),
    );
    return () => {
      handlePromise.then((h) => h?.remove?.()).catch(() => {});
    };
  }, []);

  // Byte-0 fetches that make the server resolve and memoise the upstream URL
  // ahead of time. Warmed URLs are remembered for the session so a queue
  // reshuffle doesn't re-warm what's already prepared.
  const warmedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!warmTargets || !isPlaying) return;
    const pref = user?.preferredQuality ?? "high";
    const quality = pref === "auto" ? (isCellular() ? "low" : "high") : pref;
    const controllers: AbortController[] = [];
    const timers: ReturnType<typeof setTimeout>[] = [];

    warmTargets.split("\n").filter(Boolean).forEach((base, i) => {
      const sep = base.includes("?") ? "&" : "?";
      const url = `${base}${sep}quality=${quality}`;
      if (warmedRef.current.has(url)) return;
      warmedRef.current.add(url);
      const ac = new AbortController();
      controllers.push(ac);
      // Stagger so a queue of five doesn't fire five yt-dlp resolves at once —
      // the server caps concurrent resolves and would just 503 the extras.
      // The first warm (i=0) goes immediately so the very next track a
      // listener might press Next to is already on the resolver's plate
      // before they hit the button; the rest space out to protect the pool.
      const delay = i === 0 ? 0 : 1500 + (i - 1) * 1500;
      timers.push(setTimeout(() => {
        fetch(url, { signal: ac.signal, headers: { Range: "bytes=0-0" } }).catch(() => {});
        timers.push(setTimeout(() => ac.abort(), 15000));
      }, delay));
    });

    return () => {
      timers.forEach(clearTimeout);
      controllers.forEach((c) => c.abort());
    };
  }, [warmTargets, isPlaying, user?.preferredQuality]);

  // Warm the preview-fast path for the next few queue tracks. The endpoint
  // then either has the disk cache hit ready or has the Innertube URL
  // cached in Redis (60 s), so the click-to-first-byte on the next track
  // drops from ~500 ms to ~50 ms.
  const previewWarmedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    // Single-source never plays preview-fast, so warming it only downloads
    // ~512 KB per track (and triggers an Innertube resolve server-side) for
    // nothing — right while the current song is trying to start.
    if (SINGLE_SOURCE) return;
    if (!previewFastTargets || !isPlaying) return;
    const pref = user?.preferredQuality ?? "high";
    const quality = pref === "auto" ? (isCellular() ? "low" : "high") : pref;
    const controllers: AbortController[] = [];
    const timers: ReturnType<typeof setTimeout>[] = [];
    previewFastTargets
      .split("\n")
      .filter(Boolean)
      .forEach((row, i) => {
        const [id, title, artist] = row.split("|");
        if (!id) return;
        const url =
          `/api/tracks/preview-fast?t=${encodeURIComponent(id)}` +
          `&title=${encodeURIComponent(title ?? "")}` +
          `&artist=${encodeURIComponent(artist ?? "")}` +
          `&q=${quality}`;
        if (previewWarmedRef.current.has(url)) return;
        previewWarmedRef.current.add(url);
        const ac = new AbortController();
        controllers.push(ac);
        // Space out so a burst of prewarms doesn't hammer Innertube in one
        // second. First one goes immediately; the rest at 2 s intervals so
        // they finish inside the 60 s URL cache window.
        const delay = i === 0 ? 500 : 500 + i * 2_000;
        timers.push(
          setTimeout(() => {
            fetch(url, { signal: ac.signal, credentials: "include" })
              .then((r) => r.body?.cancel().catch(() => 0))
              .catch(() => {});
            timers.push(setTimeout(() => ac.abort(), 12_000));
          }, delay),
        );
      });
    return () => {
      timers.forEach(clearTimeout);
      controllers.forEach((c) => c.abort());
    };
  }, [previewFastTargets, isPlaying, user?.preferredQuality]);

  // While preview-first is on air, use streamAheadRef to pull the CURRENT
  // track's stream bytes into the browser HTTP cache. When onEnded then
  // points audioRef.src at the same URL, canplay fires from cached bytes
  // instead of re-hitting the network.
  useEffect(() => {
    const el = streamAheadRef.current;
    if (!el) return;
    if (stageRef.current !== "preview-first" || !streamUrl) {
      if (el.src) {
        el.removeAttribute("src");
        el.load();
      }
      return;
    }
    // Start the stream pre-buffer immediately. The old 800 ms delay was to
    // avoid stealing tunnel bandwidth from the preview's first byte, but
    // preview-fast now streams from Innertube which is a different upstream
    // than the yt-dlp stream URL — the two don't contend for the same
    // connection, and every ms we delay is one less ms the stream has to
    // buffer before the ~30 s swap.
    if (el.src !== resolveAbsolute(streamUrl)) {
      el.src = streamUrl;
      el.load();
    }
    return () => {};
    // Depending on activeSrc so a stage flip (preview-first → primary via
    // the ended handler's swap) tears down the pre-buffer promptly.
  }, [streamUrl, activeSrc]);

  // Point the hidden preload element at the next-most-likely queue track.
  // The element's own `preload="auto"` attribute plus a real `src=` triggers
  // the browser to drain the response — which is what makes the SERVER
  // commit the audio to its disk cache. When the primary element then
  // requests the same URL from `onEnded`, the server response is a
  // disk_cache hit at ~10 ms and playback resumes gaplessly, which is the
  // symptom the listener reported ("next song doesn't start immediately,
  // stalls the queue on mobile"). We hold off starting the preload until
  // the current track has been playing for a few seconds so we don't
  // compete with the primary's initial buffer for xray tunnel bandwidth.
  useEffect(() => {
    const el = preloadRef.current;
    if (!el) return;
    // Same for the hidden preload element: under single-source the next
    // track starts from /api/tracks/stream, not preview-fast.
    if (SINGLE_SOURCE || !nextTrackFastKey || !isPlaying) {
      if (el.src) {
        el.removeAttribute("src");
        el.load();
      }
      return;
    }
    const [id, title, artist] = nextTrackFastKey.split("|");
    if (!id) return;
    const pref = user?.preferredQuality ?? "high";
    const quality = pref === "auto" ? (isCellular() ? "low" : "high") : pref;
    // Point the hidden preload element at the NEXT track's preview-fast
    // URL, not its full stream. When the current track ends and onEnded
    // hops audioRef.src to this exact URL, the browser reuses the buffered
    // response body (~50 ms canplay) and playback of the next track's
    // preview begins essentially instantly — matching manual-click latency
    // for auto-advance.
    const target =
      `/api/tracks/preview-fast?t=${encodeURIComponent(id)}` +
      `&title=${encodeURIComponent(title ?? "")}` +
      `&artist=${encodeURIComponent(artist ?? "")}` +
      `&q=${quality}`;
    const absolute = resolveAbsolute(target);
    if (el.src === absolute) return;
    // Same 4 s stagger as before so we don't stomp the primary's first
    // bytes. Preview-fast tends to be small (~512 KB) so once we start
    // pulling, the whole preview fits in the buffer well before the
    // current track's ~30 s swap fires.
    const timer = setTimeout(() => {
      el.src = target;
      el.load();
    }, 4000);
    return () => clearTimeout(timer);
  }, [nextTrackFastKey, isPlaying, user?.preferredQuality]);

  // ── Cross-session resume ────────────────────────────────────────────
  // On mount, when the user is signed in and nothing is currently
  // playing, ask the server for their last saved track + progress and
  // seat it into the store. We never auto-play — browsers block audio
  // autoplay before user interaction — but the track is loaded, the
  // progress bar sits at the saved position, and pressing play resumes
  // exactly there.
  const restoredRef = useRef(false);
  // The restored position, held until the listener presses play. Seating it
  // in the store isn't enough on its own: the seek effect bails while the
  // element has no duration yet, which is exactly the state of a track that
  // was only seated, so playback would start from 0:00.
  const resumeAtRef = useRef<{ id: string; at: number } | null>(null);
  useEffect(() => {
    const pending = resumeAtRef.current;
    if (!isPlaying || !pending) return;
    resumeAtRef.current = null;
    // The listener picked something else in the meantime — nothing to resume.
    if (usePlayer.getState().currentId !== pending.id || pending.at < 3) return;
    const el = audioRef.current;
    if (!el) return;
    const apply = () =>
      usePlayer.setState((s) => ({ progressSec: pending.at, seekNonce: s.seekNonce + 1 }));
    if (Number.isFinite(el.duration) && el.duration > 0) apply();
    else el.addEventListener("loadedmetadata", apply, { once: true });
  }, [isPlaying]);
  useEffect(() => {
    if (restoredRef.current) return;
    if (!user) return;
    // Only restore when the store is on its cold default (nothing meaningful
    // in the queue yet). If the user already interacted — clicked a track,
    // opened a playlist — we don't want to yank them back to yesterday's
    // song.
    const state = usePlayer.getState();
    if (state.isPlaying || state.progressSec > 0) {
      restoredRef.current = true;
      return;
    }
    restoredRef.current = true;
    // Wait for the native handoff (Android app) so a natively-playing track
    // continues from its exact second instead of the last saved one.
    Promise.all([
      handoffRef.current ?? Promise.resolve<NativeHandoff>({ active: false }),
      fetch("/api/me/playback", { credentials: "include" }).then((r) => (r.ok ? r.json() : null)),
    ])
      .then(([nat, body]: [
        NativeHandoff,
        { state?: { track: import("@/lib/mock-data").Song; progressSec: number } | null } | null,
      ]) => {
        if (!body?.state?.track) return;
        const { track } = body.state;
        const fromNative = nat.active && nat.trackId === track.id;
        const progressSec = fromNative ? Math.floor(nat.position ?? 0) : body.state.progressSec;
        // playTrack resets progressSec to 0 and flips isPlaying to true.
        // We want the opposite: mount the track, keep it paused, and
        // arm the progress slot so a play() call seeks to it. Do that
        // by patching the store directly.
        const s = usePlayer.getState();
        // If the user already picked something during the fetch, honour
        // that and skip the restore.
        if (s.isPlaying || (s.currentId && s.progressSec > 0)) return;
        usePlayer.setState({
          tracks: { ...s.tracks, [track.id]: track },
          currentId: track.id,
          isPlaying: false,
          isLoading: false,
          progressSec,
          seekNonce: s.seekNonce + 1,
        });
        resumeAtRef.current = { id: track.id, at: progressSec };
        // The app has no autoplay gate, so a native handoff keeps playing.
        if (fromNative && nat.playing) usePlayer.getState().play();
      })
      .catch(() => {});
  }, [user]);

  // ── Periodic save while playing ─────────────────────────────────────
  // Fires every ~10 s while a signed-in listener is actively playing.
  // Also captures the current position on track change and on tab
  // hide / close via `pagehide` — the "listen to the same song later"
  // experience only works if the last position we saved is close to
  // where the listener actually stopped.
  useEffect(() => {
    if (!user || !currentTrack) return;
    const save = () => {
      const s = usePlayer.getState();
      const t = s.currentId ? s.tracks[s.currentId] : null;
      if (!t) return;
      // Only save real tracks (not the seed / demo entries).
      if (!t.streamUrl && !t.previewUrl) return;
      const payload = JSON.stringify({ track: t, progressSec: Math.floor(s.progressSec) });
      // sendBeacon is what survives an unload; regular fetch is used
      // otherwise so it can carry credentials.
      const blob = new Blob([payload], { type: "application/json" });
      if (document.visibilityState === "hidden" && "sendBeacon" in navigator) {
        navigator.sendBeacon("/api/me/playback", blob);
      } else {
        fetch("/api/me/playback", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: payload,
          keepalive: true,
        }).catch(() => {});
      }
    };
    // Save immediately on track change so the resume point locks even for
    // a listener who never sat still long enough to hit the 10 s timer.
    save();
    const timer = setInterval(save, 10_000);
    const onHide = () => save();
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onHide);
      // One last save on unmount so navigating between tabs on the same
      // origin (which doesn't fire pagehide) still captures state.
      save();
    };
  }, [user, currentTrackId]);

  return (
    <>
      <audio
        ref={audioRef}
        preload="auto"
        crossOrigin="anonymous"
        style={{ position: "fixed", width: 1, height: 1, opacity: 0, pointerEvents: "none" }}
      />
      {/* Second element is deliberately muted so buffered bytes never
          make it to the speakers — its only job is to keep the browser
          pulling from the server so the disk cache warms. */}
      <audio
        ref={preloadRef}
        preload="auto"
        muted
        crossOrigin="anonymous"
        aria-hidden="true"
        style={{ position: "fixed", width: 1, height: 1, opacity: 0, pointerEvents: "none" }}
      />
      {/* Third element pre-buffers CURRENT track's stream while preview
          plays on the primary. Same URL as the primary will load at swap
          time, so the browser reuses the response body. Muted for the
          same reason as preloadRef — its only job is to pull bytes. */}
      <audio
        ref={streamAheadRef}
        preload="auto"
        muted
        crossOrigin="anonymous"
        aria-hidden="true"
        style={{ position: "fixed", width: 1, height: 1, opacity: 0, pointerEvents: "none" }}
      />
    </>
  );
}

function resolveAbsolute(url: string): string {
  if (typeof window === "undefined") return url;
  try {
    return new URL(url, window.location.href).toString();
  } catch {
    return url;
  }
}

function isCellular(): boolean {
  if (typeof navigator === "undefined") return false;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const conn = (navigator as any).connection ?? (navigator as any).mozConnection ?? (navigator as any).webkitConnection;
  if (!conn) return false;
  const t = conn.effectiveType as string | undefined;
  if (t && (t === "slow-2g" || t === "2g" || t === "3g")) return true;
  const type = conn.type as string | undefined;
  return type === "cellular";
}
