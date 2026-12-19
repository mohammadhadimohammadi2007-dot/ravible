"use client";

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { SONGS, type Song, songById } from "./mock-data";
import { api, type ApiError } from "./api-client";

const SEED_TRACKS: Record<string, Song> = Object.fromEntries(SONGS.map((s) => [s.id, s]));

/**
 * Pull suggestions for autoplay and for the shuffle blend.
 *
 * `exclude` carries `title|artist` keys of what has already played this
 * session, so a long listen keeps moving forward instead of circling the
 * same handful of tracks. Returns an empty list on any failure — callers
 * treat that as "nothing more to play" and stop cleanly.
 */
async function fetchSuggestions(
  limit: number,
  exclude: string[] = [],
  seedArtist?: string,
): Promise<Song[]> {
  try {
    const p = new URLSearchParams({ limit: String(limit) });
    if (exclude.length) p.set("exclude", exclude.slice(-120).join("\n"));
    // Seed the station off the current track's artist so autoplay drifts
    // through neighbours instead of the listener's whole-library taste.
    if (seedArtist) p.set("seedArtist", seedArtist.slice(0, 200));
    const r = await fetch(`/api/recommendations?${p}`, { cache: "no-store" });
    if (!r.ok) return [];
    const body = (await r.json()) as { songs?: Song[] };
    return (body.songs ?? []).filter((s) => s.streamUrl || s.previewUrl);
  } catch {
    return [];
  }
}

/** Session memory of what has played, so suggestions don't loop. */
const MAX_PLAYED_KEYS = 300;
function rememberPlayed(keys: string[], song: Song | undefined): string[] {
  if (!song) return keys;
  const key = `${song.title}|${song.artist}`.toLowerCase();
  if (keys[keys.length - 1] === key) return keys;
  const next = [...keys, key];
  return next.length > MAX_PLAYED_KEYS ? next.slice(-MAX_PLAYED_KEYS) : next;
}

/**
 * Push the outgoing track id onto the prev-history stack. Skips radio ids
 * (nothing to jump back to), the seed default when nothing has really been
 * played yet, and duplicate consecutive pushes. Cap at MAX_HISTORY so a
 * long listen doesn't grow memory without bound.
 */
const MAX_HISTORY = 100;
function pushHistory(history: string[], id: string | undefined): string[] {
  if (!id) return history;
  if (id.startsWith("radio:")) return history;
  if (history[history.length - 1] === id) return history;
  const next = [...history, id];
  return next.length > MAX_HISTORY ? next.slice(-MAX_HISTORY) : next;
}

/** Threshold below which "prev" jumps back instead of restarting. */
const PREV_JUMP_BACK_SEC = 3;

/** Pick a random id from the queue — the next track a shuffle listen plays. */
function pickShuffleNext(queueIds: string[]): string | null {
  if (queueIds.length === 0) return null;
  return queueIds[Math.floor(Math.random() * queueIds.length)];
}

/**
 * Endless-radio refill. Rather than waiting for the queue to hit empty (which
 * leaves a visible fetch-latency gap before the next song), top it up in the
 * background as soon as it drops below `REFILL_THRESHOLD`, seeded off the
 * current track. Combined with the server's never-empty fallback, playback
 * never actually stops until the listener changes it.
 */
const REFILL_THRESHOLD = 3;
const REFILL_BATCH = 12;

export type RepeatMode = "off" | "all" | "one";

type PlayerState = {
  roomTrackId: string | null;
  currentId: string;
  isPlaying: boolean;
  /**
   * True from the moment the user requests playback until the <audio> element
   * fires `playing` (or bails with `error`). Drives the spinner ring around
   * the play button in every player surface. AudioEngine is the sole writer.
   */
  isLoading: boolean;
  progressSec: number;
  /**
   * Bumped every time the user requests a seek (slider drag, skip 10s, etc).
   * AudioEngine watches this and writes the current progressSec into the
   * <audio> element's currentTime. Distinguishes user seeks from the audio
   * element's own tick, which must never trigger a write-back or the slider
   * fights itself.
   */
  seekNonce: number;
  /** When true, AudioEngine sets audio.loop so the current track restarts on end. */
  loopMode: boolean;
  /**
   * Repeat as the big players model it: off → the queue ends, all → the queue
   * starts over, one → the track restarts. `loopMode` is the primitive the
   * AudioEngine reads and stays derived from this ("one" ⇒ true) so room sync,
   * which sets loopMode directly, cannot desync the two.
   */
  repeatMode: RepeatMode;
  /**
   * Shuffle plays the queue in random order without reordering it, so the
   * upcoming list stays readable and toggling back off resumes the original
   * sequence. `playAll({ shuffle })` is a separate, one-shot reordering.
   */
  shuffle: boolean;
  /**
   * In shuffle mode, the id of the track `next()` will play next —
   * pre-committed rather than chosen at `next()` time, so the prewarm layer
   * can warm exactly the track that will actually play (a random pick across
   * the whole queue would otherwise rarely land on the warmed first-3). null
   * when shuffle is off or the queue is empty; treated as a best-effort hint,
   * so a stale value just falls back to a fresh random pick.
   */
  shuffleNextId: string | null;
  volume: number;
  queueIds: string[];
  /**
   * The queue as it was first built, kept so repeat-all can start it over.
   * Untouched as tracks are consumed — `queueIds` is the live remainder.
   */
  queueOrigin: string[];
  /**
   * Play history — the ids of tracks that have already finished this session,
   * newest last. `prev()` pops from here to jump back to the previous song
   * (past the seek-to-zero threshold). Not persisted; a reload starts fresh.
   * Radio ids are never pushed — a live stream has no "point" to return to.
   */
  history: string[];
  /**
   * Keep playing with suggestions once the queue runs dry. On by default,
   * the way every mainstream player behaves; `setAutoplay` turns it off for
   * listeners who want playback to stop where their queue ends.
   */
  autoplay: boolean;
  /** Guard so a burst of `ended` events can't fire several fetches at once. */
  autoplayPending: boolean;
  /** Guard so proactive refills don't stack up while one is in flight. */
  refillPending: boolean;
  /**
   * Top the queue up in the background when it drops below REFILL_THRESHOLD,
   * seeded off the current track. Safe to call often — it no-ops when
   * autoplay is off, a refill is already pending, or the queue is long
   * enough. This is what makes playback endless.
   */
  refillIfLow: () => void;
  /** `title|artist` of what has played this session, to keep suggestions moving. */
  playedKeys: string[];
  setAutoplay: (v: boolean) => void;
  liked: Record<string, boolean>;
  /** Cache of every track we've seen — seed songs + iTunes results + room queue. */
  tracks: Record<string, Song>;
  loadTrack: (t: Song) => void;
  loadTracks: (list: Song[]) => void;
  playTrack: (t: Song) => void;
  /**
   * Start a list and queue the rest of it behind the first track.
   *
   * This is what "Play all" / "Shuffle" need. Calling playTrack() with one
   * song leaves queueIds empty, and next() deliberately stops on an empty
   * queue — so playback died at the end of the first song unless the user
   * had hand-queued everything. Pass `shuffle` to randomise the order.
   */
  playAll: (list: Song[], opts?: { shuffle?: boolean }) => void;
  play: (id?: string) => void;
  pause: () => void;
  toggle: () => void;
  next: () => void;
  prev: () => void;
  /** User-initiated seek — call from UI. Bumps seekNonce. */
  seek: (sec: number) => void;
  /** Audio-tick sync — call from AudioEngine only. No nonce bump. */
  syncProgress: (sec: number) => void;
  setLoopMode: (v: boolean) => void;
  setRepeatMode: (m: RepeatMode) => void;
  /** off → all → one → off, the order the transport button cycles through. */
  cycleRepeat: () => void;
  toggleShuffle: () => void;
  setVolume: (v: number) => void;
  addToQueue: (id: string) => void;
  removeFromQueue: (id: string) => void;
  /**
   * Jump to the queue entry at `index`: play it now and keep only what came
   * after it. The entries in front of it are skipped, the way tapping a row
   * in any player's "up next" works.
   */
  playFromQueue: (index: number) => void;
  /**
   * Reorder the queue by moving the item at `from` to `to` (both zero-based
   * indices into `queueIds`). Out-of-range indices are clamped, and a no-op
   * move leaves state untouched so the panel doesn't re-render for nothing.
   */
  moveInQueue: (from: number, to: number) => void;
  clearQueue: () => void;
  /** AudioEngine bridge — never call from UI code. */
  setLoading: (v: boolean) => void;
  /**
   * Toggle like on a song. Optimistically flips local state, then persists to
   * the server. Pass the full Song so we can create the track row server-side
   * on first like. When the caller only has an id (already-liked track), the
   * store looks up the Song from its own cache.
   */
  toggleLike: (song: Song | string) => void;
  /** Replace local likes with the authoritative set from GET /api/likes. */
  hydrateLikesFromServer: () => Promise<void>;
  /**
   * Returns the track metadata for `currentId`, or null when nothing sensible
   * lives there — e.g. a `radio:*` id that hasn't been loaded into the cache
   * yet. Callers already guard on this and hide themselves when null.
   */
  current: () => Song | null;
};

export const usePlayer = create<PlayerState>()(
  persist(
    (set, get) => ({
  roomTrackId: null,
  currentId: SONGS[0].id,
  isPlaying: false,
  isLoading: false,
  progressSec: 0,
  seekNonce: 0,
  loopMode: false,
  repeatMode: "off",
  shuffle: false,
  shuffleNextId: null,
  volume: 0.7,
  queueIds: [],
  queueOrigin: [],
  history: [],
  autoplay: true,
  autoplayPending: false,
  refillPending: false,
  playedKeys: [],
  setAutoplay: (v) => set({ autoplay: !!v }),
  refillIfLow: () => {
    const s = get();
    if (!s.autoplay || s.refillPending) return;
    if (s.queueIds.length >= REFILL_THRESHOLD) return;
    // Don't build a station off a live radio stream — it has no artist seed.
    if (s.currentId.startsWith("radio:")) return;
    const seedArtist = s.tracks[s.currentId]?.artist;
    set({ refillPending: true });
    void fetchSuggestions(REFILL_BATCH, s.playedKeys, seedArtist)
      .then((songs) => {
        set((cur) => {
          const have = new Set([cur.currentId, ...cur.queueIds]);
          const fresh = songs.filter(
            (x) => !have.has(x.id) && (x.streamUrl || x.previewUrl),
          );
          if (fresh.length === 0) return { refillPending: false };
          return {
            tracks: { ...cur.tracks, ...Object.fromEntries(fresh.map((t) => [t.id, t])) },
            queueIds: [...cur.queueIds, ...fresh.map((t) => t.id)],
            refillPending: false,
          };
        });
      })
      .catch(() => set({ refillPending: false }));
  },
  liked: {},
  tracks: SEED_TRACKS,
  loadTrack: (t) => set((s) => ({ tracks: { ...s.tracks, [t.id]: t } })),
  loadTracks: (list) =>
    set((s) => {
      const next = { ...s.tracks };
      for (const t of list) next[t.id] = t;
      return { tracks: next };
    }),
  playTrack: (t) =>
    set((s) => {
      // Seed tracks in mock-data have no streamUrl — there is literally no
      // audio source to play. Setting isPlaying=true for those made the tick
      // loop phantom-advance progressSec while nothing was audible. Only mark
      // as playing when a real source exists; UI still shows the metadata via
      // `current()`.
      // A track is playable if EITHER the resolved stream URL or the 30-s
      // iTunes preview URL exists — the audio engine falls back to the
      // preview when the primary stream fails, so a track with only a
      // preview should still show up as playable.
      const hasAudio = !!(t.streamUrl || t.previewUrl);
      // Only push to history if the user was actually listening to something
      // (not just landing on the seed default with no progress). This keeps
      // "prev" from surfacing a track that never really played.
      const wasPlaying = s.isPlaying || s.progressSec > 0;
      const nextHistory =
        wasPlaying && s.currentId && s.currentId !== t.id
          ? pushHistory(s.history, s.currentId)
          : s.history;
      return {
        tracks: { ...s.tracks, [t.id]: t },
        currentId: t.id,
        isPlaying: hasAudio,
        isLoading: hasAudio,
        progressSec: 0,
        playedKeys: rememberPlayed(s.playedKeys, t),
        history: nextHistory,
      };
    }),
  playAll: (list, opts) =>
    set((s) => {
      const playable = list.filter((t) => t.streamUrl || t.previewUrl);
      if (playable.length === 0) return {};

      let ordered = playable;
      if (opts?.shuffle) {
        // Fisher-Yates on a copy. `sort(() => Math.random() - 0.5)` is the
        // usual shortcut and is measurably biased — with a real queue the
        // user would notice the same few songs leading every time.
        ordered = [...playable];
        for (let i = ordered.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
        }
      }

      const tracks = { ...s.tracks };
      for (const t of ordered) tracks[t.id] = t;

      const [first, ...rest] = ordered;

      // Shuffle blends a suggestion into the queue, the way the big players
      // do — a shuffled listen should surface something you don't own, not
      // just reorder what you already have. Fired after the queue is set so
      // playback starts immediately and the extra track slots in behind it.
      if (opts?.shuffle) {
        void fetchSuggestions(2, [...s.playedKeys, `${first.title}|${first.artist}`.toLowerCase()])
          .then((extra) => {
            if (extra.length === 0) return;
            set((cur) => {
              const pick = extra.find((e) => !cur.queueIds.includes(e.id));
              if (!pick) return {};
              // Drop it a few tracks in rather than at the very end, where a
              // listener would rarely reach it.
              const q = [...cur.queueIds];
              const at = Math.min(q.length, 2 + Math.floor(Math.random() * 3));
              q.splice(at, 0, pick.id);
              return { tracks: { ...cur.tracks, [pick.id]: pick }, queueIds: q };
            });
          });
      }

      return {
        tracks,
        currentId: first.id,
        queueIds: rest.map((t) => t.id),
        // Full list, current track included — repeat-all restarts from the top.
        queueOrigin: ordered.map((t) => t.id),
        isPlaying: true,
        isLoading: true,
        progressSec: 0,
        playedKeys: rememberPlayed(s.playedKeys, first),
        // A "play all" is a fresh start — the old history belongs to a
        // different listening session and would strand the user in tracks
        // that have nothing to do with the list they just kicked off.
        history: [],
        // Pre-commit the first shuffle pick so prewarm targets it.
        shuffleNextId: s.shuffle ? pickShuffleNext(rest.map((t) => t.id)) : null,
      };
    }),
  play: (id) =>
    set((s) => ({
      currentId: id ?? s.currentId,
      isPlaying: true,
      progressSec: id ? 0 : s.progressSec,
    })),
  pause: () => set({ isPlaying: false, isLoading: false }),
  toggle: () => set((s) => ({ isPlaying: !s.isPlaying, isLoading: !s.isPlaying })),
  next: () => {
    const s = get();
    // Only advance into a real, user-visible queue. An older fallback walked
    // `Object.keys(s.tracks)` — a running cache of every song the app ever
    // loaded — and the "next" it produced was whatever happened to sit after
    // the current one, which is random from the listener's point of view.
    // Shuffle picks from anywhere in the queue rather than reordering it, so
    // the "up next" list a listener can see stays the queue they built and
    // switching shuffle off resumes the original order mid-listen.
    let pickAt = 0;
    if (s.shuffle && s.queueIds.length > 1) {
      // Play the pre-committed shuffle pick (the one prewarm warmed) if it's
      // still in the queue; otherwise choose now.
      const idx = s.shuffleNextId ? s.queueIds.indexOf(s.shuffleNextId) : -1;
      pickAt = idx >= 0 ? idx : Math.floor(Math.random() * s.queueIds.length);
    }
    const head = s.queueIds[pickAt];
    const rest = s.queueIds.filter((_, i) => i !== pickAt);
    if (head) {
      const nextTrack = s.tracks[head];
      const hasAudio = !!(nextTrack && (nextTrack.streamUrl || nextTrack.previewUrl));
      set({
        currentId: head,
        queueIds: rest,
        progressSec: 0,
        isPlaying: hasAudio,
        isLoading: hasAudio,
        playedKeys: rememberPlayed(s.playedKeys, nextTrack),
        history: pushHistory(s.history, s.currentId),
        // Pre-commit the NEXT shuffle pick from what remains, so the prewarm
        // layer warms the right track before the listener reaches it.
        shuffleNextId: s.shuffle ? pickShuffleNext(rest) : null,
      });
      return;
    }

    // Queue is empty. Repeat-all takes priority over autoplay: the listener
    // asked for this list on a loop, so start it over instead of wandering
    // off into suggestions.
    if (s.repeatMode === "all" && s.queueOrigin.length > 0) {
      const [first, ...queued] = s.queueOrigin;
      const firstTrack = s.tracks[first];
      const hasAudio = !!(firstTrack && (firstTrack.streamUrl || firstTrack.previewUrl));
      set({
        currentId: first,
        queueIds: queued,
        progressSec: 0,
        isPlaying: hasAudio,
        isLoading: hasAudio,
        playedKeys: rememberPlayed(s.playedKeys, firstTrack),
        history: pushHistory(s.history, s.currentId),
        shuffleNextId: s.shuffle ? pickShuffleNext(queued) : null,
      });
      return;
    }

    // Rather than stopping dead, keep going with suggestions — the autoplay
    // behaviour every mainstream player has. Guarded so a burst of `ended`
    // events can't fire several fetches at once, and so a failed fetch still
    // lands on a clean stop.
    if (!s.autoplay || s.autoplayPending) {
      set({ isPlaying: false, isLoading: false, progressSec: 0 });
      return;
    }
    const seedArtist = s.tracks[s.currentId]?.artist;
    set({ autoplayPending: true, isLoading: true });
    void fetchSuggestions(12, get().playedKeys, seedArtist)
      .then((songs) => {
        if (songs.length === 0) {
          set({ isPlaying: false, isLoading: false, progressSec: 0, autoplayPending: false });
          return;
        }
        const [first, ...queued] = songs;
        set((cur) => ({
          tracks: { ...cur.tracks, ...Object.fromEntries(songs.map((t) => [t.id, t])) },
          currentId: first.id,
          queueIds: queued.map((t) => t.id),
          progressSec: 0,
          isPlaying: true,
          isLoading: true,
          autoplayPending: false,
          history: pushHistory(cur.history, cur.currentId),
          shuffleNextId: cur.shuffle ? pickShuffleNext(queued.map((t) => t.id)) : null,
        }));
      })
      .catch(() => {
        set({ isPlaying: false, isLoading: false, progressSec: 0, autoplayPending: false });
      });
  },
  prev: () =>
    set((s) => {
      // Standard player behaviour: past a short window into the track,
      // "prev" restarts the current song. Only within the first few seconds
      // (or when the listener is on a radio stream that has nowhere to seek
      // to) do we actually walk back one entry.
      const wantJumpBack =
        s.history.length > 0 &&
        (s.progressSec <= PREV_JUMP_BACK_SEC || s.currentId.startsWith("radio:"));
      if (!wantJumpBack) {
        return { progressSec: 0, seekNonce: s.seekNonce + 1 };
      }
      const prevId = s.history[s.history.length - 1];
      const prevTrack = s.tracks[prevId];
      const hasAudio = !!(prevTrack && (prevTrack.streamUrl || prevTrack.previewUrl));
      if (!hasAudio) {
        // History pointed at something we can no longer play (cache eviction,
        // resolver dropped it) — restart instead of getting stuck.
        return {
          progressSec: 0,
          seekNonce: s.seekNonce + 1,
          history: s.history.slice(0, -1),
        };
      }
      // Put the outgoing current back on the front of the queue so pressing
      // "next" brings the user right back to where they were.
      const returnedQueue =
        s.currentId && !s.currentId.startsWith("radio:")
          ? [s.currentId, ...s.queueIds]
          : s.queueIds;
      return {
        currentId: prevId,
        queueIds: returnedQueue,
        history: s.history.slice(0, -1),
        progressSec: 0,
        isPlaying: true,
        isLoading: true,
        playedKeys: rememberPlayed(s.playedKeys, prevTrack),
      };
    }),
  seek: (sec) =>
    set((s) => ({ progressSec: Math.max(0, sec), seekNonce: s.seekNonce + 1 })),
  syncProgress: (sec) => set({ progressSec: Math.max(0, sec) }),
  // Rooms sync repeat by calling setLoopMode straight from the server tick,
  // so this is the one place that keeps the boolean and the tri-state aligned.
  setLoopMode: (v) => set({ loopMode: !!v, repeatMode: v ? "one" : "off" }),
  setRepeatMode: (m) => set({ repeatMode: m, loopMode: m === "one" }),
  cycleRepeat: () =>
    set((s) => {
      const order: RepeatMode[] = ["off", "all", "one"];
      const next = order[(order.indexOf(s.repeatMode) + 1) % order.length];
      return { repeatMode: next, loopMode: next === "one" };
    }),
  toggleShuffle: () =>
    set((s) => {
      const shuffle = !s.shuffle;
      return { shuffle, shuffleNextId: shuffle ? pickShuffleNext(s.queueIds) : null };
    }),
  setVolume: (v) => set({ volume: Math.max(0, Math.min(1, v)) }),
  addToQueue: (id) => set((s) => ({ queueIds: [...s.queueIds, id] })),
  playFromQueue: (index) => {
    const s = get();
    const id = s.queueIds[index];
    const track = id ? s.tracks[id] : undefined;
    if (!track) return;
    // playTrack owns history and the playable check; the queue is trimmed
    // after it so the rest of "up next" survives the jump.
    s.playTrack(track);
    set((cur) => ({ queueIds: cur.queueIds.slice(index + 1) }));
  },
  removeFromQueue: (id) =>
    set((s) => ({ queueIds: s.queueIds.filter((q) => q !== id) })),
  moveInQueue: (from, to) =>
    set((s) => {
      const len = s.queueIds.length;
      if (len < 2) return {};
      const src = Math.max(0, Math.min(len - 1, from));
      const dst = Math.max(0, Math.min(len - 1, to));
      if (src === dst) return {};
      const next = [...s.queueIds];
      const [moved] = next.splice(src, 1);
      next.splice(dst, 0, moved);
      return { queueIds: next };
    }),
  clearQueue: () => set({ queueIds: [], queueOrigin: [] }),
  setLoading: (v) => set({ isLoading: !!v }),
  toggleLike: (arg) => {
    const s = get();
    const id = typeof arg === "string" ? arg : arg.id;
    const song = typeof arg === "string" ? s.tracks[arg] : arg;
    const wasLiked = !!s.liked[id];
    const nextLiked = !wasLiked;

    // Optimistic UI: flip immediately, and cache the Song metadata so the
    // library page can render it even before a server round-trip completes.
    set((prev) => ({
      liked: { ...prev.liked, [id]: nextLiked },
      tracks: song ? { ...prev.tracks, [id]: song } : prev.tracks,
    }));

    // Fire-and-forget server sync — rollback on failure. Uses api() so the
    // CSRF token is attached; a raw fetch would be rejected with 403 bad_csrf
    // now that /api/likes requires it. Unauth (401) is a valid state (guest
    // user), keep the local flip so likes work offline.
    const req: Promise<unknown> = nextLiked
      ? song
        ? api("/api/likes", { method: "POST", body: JSON.stringify(song) })
        : Promise.reject({ status: 400, code: "no_song" } as ApiError)
      : api(`/api/likes?trackId=${encodeURIComponent(id)}`, { method: "DELETE" });

    req.catch((e) => {
      const status = (e as ApiError).status;
      if (status === 401) return; // guest — local flip stays
      set((prev) => ({ liked: { ...prev.liked, [id]: wasLiked } }));
      useToasts.getState().push({
        title: nextLiked ? "Couldn't save your like" : "Couldn't unlike",
        detail: status
          ? `Server responded ${status}. Try again in a moment.`
          : "Check your connection and try again.",
      });
    });
  },
  hydrateLikesFromServer: async () => {
    try {
      const r = await fetch("/api/likes", { cache: "no-store" });
      if (!r.ok) return; // 401 = guest; leave localStorage-only likes intact
      const data = (await r.json()) as { songs: Song[] };
      set((prev) => {
        const liked: Record<string, boolean> = {};
        const tracks = { ...prev.tracks };
        for (const song of data.songs) {
          liked[song.id] = true;
          tracks[song.id] = song;
        }
        return { liked, tracks };
      });
    } catch {
      // Network glitch — leave whatever's in localStorage.
    }
  },
  current: () => {
    const id = get().currentId;
    // `songById` used to fall back to `SONGS[0]` for unknown ids, which meant
    // a radio: id (e.g. "radio:lofi") that hadn't been loaded into the track
    // cache yet would silently return a completely unrelated seed song. Now
    // we return null when there's no real match; callers already handle the
    // no-song case (mini-player hides itself, sheet closes, etc.).
    const t = get().tracks[id];
    if (t) return t;
    // Only fall back for canonical seed ids ("s1", "s2", …). Anything else
    // (radio:*, cuid track ids) shouldn't masquerade as another song.
    return /^s\d+$/.test(id) ? songById(id) : null;
  },
    }),
    {
      name: "ravible-player",
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({
        liked: s.liked,
        volume: s.volume,
        loopMode: s.loopMode,
        repeatMode: s.repeatMode,
        shuffle: s.shuffle,
      }),
      skipHydration: true,
    },
  ),
);

type ToastKind = "info" | "success" | "join" | "queue" | "song" | "error";

type ToastPayload = {
  id: number;
  title: string;
  detail?: string;
  kind?: ToastKind;
  icon?: string;
  /**
   * How long (ms) the toast stays before auto-dismissing. Errors default to
   * a longer window (8 s) so a user coming back from a distraction still
   * sees the message; casual info toasts stick to the shorter 4.2 s. Pass
   * `0` to disable auto-dismiss entirely — the toast then only leaves via
   * user click / Enter / Space.
   */
  duration?: number;
};

const DEFAULT_DURATION_BY_KIND: Record<ToastKind, number> = {
  info: 4200,
  success: 4200,
  join: 4200,
  queue: 4200,
  song: 4200,
  error: 8000,
};

type ToastState = {
  toasts: ToastPayload[];
  push: (t: Omit<ToastPayload, "id">) => void;
  dismiss: (id: number) => void;
};

export const useToasts = create<ToastState>((set) => ({
  toasts: [],
  push: (t) => {
    const id = Date.now() + Math.random();
    set((s) => ({ toasts: [...s.toasts, { ...t, id }] }));
    const duration =
      t.duration ?? DEFAULT_DURATION_BY_KIND[t.kind ?? "info"] ?? 4200;
    if (duration > 0) {
      setTimeout(() => {
        set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) }));
      }, duration);
    }
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

/**
 * UI-only ephemeral state that doesn't belong in the player state or the toast
 * queue. Right now this just tracks whether the full-screen "now playing"
 * sheet is open. Not persisted — a page reload closes the sheet.
 */
type UIState = {
  nowPlayingOpen: boolean;
  /**
   * Which face the sheet opens on. The player bar's lyrics button wants the
   * words immediately; every other entry point wants the cover. The sheet can
   * still flip between them once open, so this only seeds the initial view.
   */
  nowPlayingLyrics: boolean;
  openNowPlaying: (opts?: { lyrics?: boolean }) => void;
  closeNowPlaying: () => void;
  /** Desktop side panel with artist detail and what's next. */
  panelOpen: boolean;
  togglePanel: () => void;
  openPanel: () => void;
  closePanel: () => void;
};

export const useUI = create<UIState>((set) => ({
  nowPlayingOpen: false,
  nowPlayingLyrics: false,
  openNowPlaying: (opts) =>
    set({ nowPlayingOpen: true, nowPlayingLyrics: !!opts?.lyrics }),
  closeNowPlaying: () => set({ nowPlayingOpen: false }),
  // The right rail starts CLOSED. It opens the first time a song actually
  // starts playing (see app-shell's isPlaying rising-edge effect), not on
  // page load — a visitor who just arrived shouldn't be greeted by an
  // empty "Nothing playing" column. Once open, the user can still close
  // it and it stays closed until the next play.
  panelOpen: false,
  togglePanel: () => set((s) => ({ panelOpen: !s.panelOpen })),
  openPanel: () => set({ panelOpen: true }),
  closePanel: () => set({ panelOpen: false }),
}));
