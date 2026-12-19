"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";
import { usePlayer, useToasts } from "@/lib/store";
import { useSession } from "@/components/session-provider";
import { isCellular } from "@/lib/stream-url";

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

export function AudioEngine() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const { user } = useSession();
  const currentTrack = usePlayer((s) => s.tracks[s.currentId]);
  const refillIfLow = usePlayer((s) => s.refillIfLow);
  const rawStreamUrl = currentTrack?.streamUrl !== currentTrack?.previewUrl
    ? currentTrack?.streamUrl : undefined;
  const currentTrackId = currentTrack?.id;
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

  const isRoomTrack = usePlayer((s) => !!s.roomTrackId && s.roomTrackId === s.currentId);
  const preference = isRoomTrack ? "high" : user?.preferredQuality ?? "high";
  const quality = preference === "auto" ? (isCellular() ? "low" : "high") : preference;
  const streamUrl = useMemo(() => withQuality(rawStreamUrl, quality), [rawStreamUrl, quality]);

  const isPlaying = usePlayer((s) => s.isPlaying);
  const volume = usePlayer((s) => s.volume);
  const seekNonce = usePlayer((s) => s.seekNonce);
  const syncProgress = usePlayer((s) => s.syncProgress);
  const loopMode = usePlayer((s) => s.loopMode);
  const pause = usePlayer((s) => s.pause);
  const setLoading = usePlayer((s) => s.setLoading);

  const activeSrc = streamUrl;
  const pendingSeekRef = useRef<{ id: string; seconds: number } | null>(null);

  const reportUnavailable = useCallback(() => {
    if (!usePlayer.getState().isPlaying) return;
    audioRef.current?.pause();
    setLoading(false);
    pause();
    useToasts.getState().push({
      title: "Full track unavailable",
      detail: activeSrc?.startsWith("/api/tg-stream/")
        ? "This Telegram upload has no direct playback link."
        : "A full-length audio source could not be played on this device.",
      kind: "error",
    });
  }, [activeSrc, pause, setLoading]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (!activeSrc) {
      el.removeAttribute("src");
      el.load();
      return;
    }
    const target = new URL(activeSrc, window.location.href).href;
    if (el.src !== target) el.src = target;
  }, [activeSrc]);

  // Buffering signal → store. `waiting`/`stalled` mean we're waiting for
  // bytes; `playing`/`canplay` mean we're ready; `pause` mirrors an idle
  // element. A failed full-length source stops playback.
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    const startLoad = () => setLoading(true);
    const stopLoad = () => setLoading(false);
    // Once the audio's own metadata is loaded, the element's `duration`
    // is the AUTHORITATIVE playback length — it beats iTunes' catalog
    // value, which is what shipped the "2:01 / 1:45" progress-bar
    // overshoot. Push it into the store's Song record so the mini-
    // player, now-playing sheet, queue panel, and room view all render
    // the real length.
    const onLoadedMetadata = () => {
      const d = el.duration;
      if (!Number.isFinite(d) || d <= 0) return;
      const store = usePlayer.getState();
      const cur = store.currentId ? store.tracks[store.currentId] : null;
      if (!cur) return;
      if (activeSrc?.startsWith("/api/tracks/stream?") && cur.durationSec > 31 && d <= 31) {
        el.removeAttribute("src");
        el.load();
        reportUnavailable();
        return;
      }
      const pendingSeek = pendingSeekRef.current;
      if (pendingSeek && pendingSeek.id === usePlayer.getState().currentId) {
        el.currentTime = Math.min(pendingSeek.seconds, Math.max(0, d - 0.1));
        pendingSeekRef.current = null;
      }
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
    el.addEventListener("error", reportUnavailable);
    el.addEventListener("loadedmetadata", onLoadedMetadata);
    el.addEventListener("durationchange", onLoadedMetadata);
    return () => {
      el.removeEventListener("loadstart", startLoad);
      el.removeEventListener("waiting", startLoad);
      el.removeEventListener("stalled", startLoad);
      el.removeEventListener("playing", stopLoad);
      el.removeEventListener("canplay", stopLoad);
      el.removeEventListener("pause", stopLoad);
      el.removeEventListener("error", reportUnavailable);
      el.removeEventListener("loadedmetadata", onLoadedMetadata);
      el.removeEventListener("durationchange", onLoadedMetadata);
    };
  }, [activeSrc, reportUnavailable, setLoading]);

  // Play or pause when the store or selected full-length source changes.
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (!activeSrc) {
      if (isPlaying) reportUnavailable();
      return;
    }
    if (isPlaying) {
      el.play().catch(() => {
        // Autoplay blocked, or the newly-swapped src rejected. Either way,
        // let the error handler decide what to do next; if it's a real load
        // failure that will fire `error` and stop playback.
        console.warn("[AudioEngine] play() rejected");
      });
    } else {
      el.pause();
    }
  }, [isPlaying, activeSrc, reportUnavailable]);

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
      const state = usePlayer.getState();
      if (pendingSeekRef.current?.id === state.currentId) return;
      const prev = state.progressSec;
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
      const before = usePlayer.getState();
      if (before.currentId === before.roomTrackId) {
        before.pause();
        return;
      }
      before.next();
      const after = usePlayer.getState();
      if (after.currentId === before.currentId) return; // queue empty, autoplay pending or off
      if (!after.isPlaying) return; // store decided we should stop
      const t = after.tracks[after.currentId];
      if (!t) return;
      const source = t.streamUrl !== t.previewUrl ? withQuality(t.streamUrl, quality) : undefined;
      if (!source) return;
      el.src = source;
      el.play().catch(() => {});
    };
    el.addEventListener("timeupdate", onTimeUpdate);
    el.addEventListener("ended", onEnded);
    return () => {
      el.removeEventListener("timeupdate", onTimeUpdate);
      el.removeEventListener("ended", onEnded);
    };
  }, [quality, syncProgress]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el || seekNonce === 0) return;
    const { currentId, progressSec } = usePlayer.getState();
    if (!activeSrc || el.readyState < HTMLMediaElement.HAVE_METADATA) {
      pendingSeekRef.current = { id: currentId, seconds: progressSec };
      return;
    }
    pendingSeekRef.current = null;
    if (Number.isFinite(el.duration) && Math.abs(el.currentTime - progressSec) > 0.25) {
      el.currentTime = Math.min(progressSec, Math.max(0, el.duration - 0.1));
    }
  }, [activeSrc, currentTrackId, seekNonce]);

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
      streamUrl: activeSrc ? new URL(activeSrc, window.location.origin).href : "",
      position: Math.max(0, usePlayer.getState().progressSec),
      duration: duration > 0 ? duration : undefined,
    });
  };
  useEffect(() => {
    if (isPlaying) playedOnceRef.current = true;
    pushNativeRef.current();
  }, [activeSrc, currentTrack, isPlaying, seekNonce]);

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

  // Resolve upcoming providers without downloading their audio.
  const warmedRef = useRef(new Set<string>());
  useEffect(() => {
    if (!warmTargets || !isPlaying) return;
    const controller = new AbortController();
    const timers = warmTargets.split("\n")
      .filter((url) => url.startsWith("/api/tracks/stream?"))
      .map((base, index) => setTimeout(() => {
        const url = `${withQuality(base, quality)}&warm=1`;
        if (warmedRef.current.has(url)) return;
        warmedRef.current.add(url);
        fetch(url, { signal: controller.signal }).then((response) => {
          if (!response.ok) warmedRef.current.delete(url);
        }).catch(() => warmedRef.current.delete(url));
      }, index * 1500));
    return () => {
      controller.abort();
      timers.forEach(clearTimeout);
    };
  }, [warmTargets, isPlaying, quality]);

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
    <audio
      ref={audioRef}
      preload="auto"
      aria-hidden="true"
      style={{ position: "fixed", width: 1, height: 1, opacity: 0, pointerEvents: "none" }}
    />
  );
}

function withQuality(url: string | undefined, quality: string): string | undefined {
  return url?.startsWith("/api/tracks/stream?")
    ? `${url}&quality=${quality}`
    : url;
}
