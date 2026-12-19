/**
 * Radio station catalogue.
 *
 * A station is defined one of two ways, and `streamUrl` is strongly preferred:
 *
 *   streamUrl  — a plain Icecast/MP3 endpoint. `/api/radio/stream/:id` just
 *                redirects the app to the station. No yt-dlp, no ffmpeg, no
 *                transcode, and it reaches this host directly: ordinary
 *                internet radio is not blocked here, only Google is.
 *
 *   youtubeUrl — a 24/7 YouTube live stream. Needs yt-dlp to resolve an HLS
 *                manifest and a per-station ffmpeg to transmux it to MP3.
 *                Fragile by comparison: YouTube's segment fetches are refused
 *                from this host's IP, the video id goes stale whenever the
 *                channel restarts its broadcast, and ffmpeg can't tunnel the
 *                segment requests through an HTTP proxy to work around it.
 *
 * Adding a station: append to STATIONS. Give it a `streamUrl` unless the
 * content genuinely only exists on YouTube.
 */

export type RadioStation = {
  id: string;
  name: string;
  tagline: string;
  /**
   * Direct audio stream (Icecast/Shoutcast MP3 or AAC). Takes precedence
   * over `youtubeUrl` when both are present.
   */
  streamUrl?: string;
  /** YouTube URL — must be a 24/7 live stream, not a normal video. */
  youtubeUrl?: string;
  /**
   * Who runs the upstream station. Shown in the UI: these services publish
   * their endpoints for third-party players on the understanding that they
   * get named, and several are listener-funded rather than ad-funded.
   */
  credit?: string;
  /**
   * Optional cover image (path under /public, or an absolute URL). When set,
   * RadioCover shows it instead of the generated gradient tile.
   */
  imageUrl?: string;
  tags: string[];
  vibe: {
    emoji: string;
    from: string;
    via: string;
    to: string;
  };
};

export const STATIONS: RadioStation[] = [
  {
    id: "lofi-girl",
    imageUrl: "/radio/rainy-window.webp",
    name: "lofi hip hop radio",
    tagline: "beats to relax / study to",
    // Was a YouTube live id that has since gone dead ("This live stream
    // recording is not available"). A plain Icecast endpoint has no id to go
    // stale and needs no resolve step at all.
    streamUrl: "https://lofi-radio.stream.laut.fm/lofi-radio",
    credit: "laut.fm — Lofi Radio",
    tags: ["Lofi", "Study", "Chill"],
    vibe: { emoji: "📚", from: "#4C1D95", via: "#7C3AED", to: "#F472B6" },
  },
  {
    id: "night-drive",
    imageUrl: "/radio/starry-night.webp",
    name: "Night Drive",
    tagline: "Neon-lit synthwave for the long road.",
    // laut.fm, same host as the lofi station. Picked over the SomaFM
    // channels that were here before: those lean niche/eclectic, while
    // these play recognisable tracks and carry no mid-stream ads.
    streamUrl: "https://synthwave.stream.laut.fm/synthwave",
    credit: "laut.fm — Synthwave",
    tags: ["Synthwave", "Night", "Drive"],
    vibe: { emoji: "🌃", from: "#0F172A", via: "#3730A3", to: "#F97316" },
  },
  {
    id: "deep-mood",
    imageUrl: "/radio/sunset-bedroom.webp",
    name: "Deep Mood",
    tagline: "Chillout and downtempo for the whole evening.",
    streamUrl: "https://chillout.stream.laut.fm/chillout",
    credit: "laut.fm — Chillout",
    tags: ["Chillout", "Downtempo", "Focus"],
    vibe: { emoji: "🎧", from: "#0F766E", via: "#14B8A6", to: "#A7F3D0" },
  },
  {
    id: "retro-jazz",
    imageUrl: "/radio/cafe.webp",
    name: "Jazz Room",
    tagline: "Soul, funk and modern jazz on rotation.",
    streamUrl: "https://jazz.stream.laut.fm/jazz",
    credit: "laut.fm — Jazz",
    tags: ["Jazz", "Soul", "Funk"],
    vibe: { emoji: "🎷", from: "#7C2D12", via: "#B45309", to: "#F59E0B" },
  },
  {
    id: "indie-pop",
    imageUrl: "/radio/coding-desk.webp",
    name: "Indie Radio",
    tagline: "Indie hits and new gems.",
    // SomaFM's Indie Pop Rocks — listener-supported, no ads, reachable from
    // the VPS without the proxy.
    streamUrl: "https://ice1.somafm.com/indiepop-128-mp3",
    credit: "SomaFM — Indie Pop Rocks!",
    tags: ["Indie", "Pop", "Alt"],
    vibe: { emoji: "🎸", from: "#831843", via: "#DB2777", to: "#FDA4AF" },
  },
  {
    id: "focus",
    imageUrl: "/radio/coding-desk.webp",
    name: "Focus Radio",
    tagline: "Ambient space for deep work.",
    streamUrl: "https://ice1.somafm.com/dronezone-128-mp3",
    credit: "SomaFM — Drone Zone",
    tags: ["Ambient", "Focus", "Study"],
    vibe: { emoji: "🎯", from: "#0C4A6E", via: "#0284C7", to: "#7DD3FC" },
  },
  {
    id: "workout",
    imageUrl: "/radio/dj-club.webp",
    name: "Workout Radio",
    tagline: "High-energy beats for training.",
    streamUrl: "https://workout.stream.laut.fm/workout",
    credit: "laut.fm — Workout",
    tags: ["Workout", "Dance", "Energy"],
    vibe: { emoji: "⚡", from: "#7C2D12", via: "#EA580C", to: "#FACC15" },
  },
  {
    id: "party",
    imageUrl: "/radio/dj-club.webp",
    name: "Party Radio",
    tagline: "Chart hits to turn it up.",
    streamUrl: "https://top40.stream.laut.fm/top40",
    credit: "laut.fm — Top 40",
    tags: ["Pop", "Charts", "Party"],
    vibe: { emoji: "🪩", from: "#581C87", via: "#A21CAF", to: "#F0ABFC" },
  },
];

export function getStation(id: string): RadioStation | undefined {
  return STATIONS.find((s) => s.id === id);
}

/**
 * Radio "songs" are synthetic Song objects the player consumes. `id` is
 * prefixed `radio:` so mini-player / audio-engine can special-case them
 * (hide seek bar, hide like, show "LIVE"). Duration is set huge so nothing
 * in the seek UI treats them as finite.
 */
export function stationToSong(s: RadioStation) {
  return {
    id: `radio:${s.id}`,
    title: s.name,
    artist: "Radio · " + s.tags.join(" · "),
    album: s.tagline,
    durationSec: 24 * 3600,
    genre: "Radio",
    artworkUrl: undefined,
    previewUrl: undefined,
    streamUrl: `/api/radio/stream/${s.id}`,
  };
}

/** True if a Song.id belongs to a radio station. Used to swap UI. */
export function isRadioSongId(id: string | undefined | null): boolean {
  return !!id && id.startsWith("radio:");
}
