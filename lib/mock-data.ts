export type Song = {
  id: string;
  title: string;
  artist: string;
  album: string;
  /** Catalog / canonical duration — comes from iTunes (or whoever the
   *  discovery source was). Used until the audio element reports the
   *  ACTUAL playback duration; then `resolvedDurationSec` takes over.
   *  A 2:01 audio file with a 1:45 catalog entry used to render as
   *  "1:45" total while the progress bar walked past it — that bug is
   *  what makes `resolvedDurationSec` load-bearing UI state. */
  durationSec: number;
  /** Real audio duration from the upstream extractor (the media provider).
   *  Populated on `loadedmetadata` from the primary `<audio>` element,
   *  optionally seeded by the server via the `X-Ravible-Duration`
   *  response header. Absent for tracks that never finished loading. */
  resolvedDurationSec?: number;
  genre: string;
  artworkUrl?: string;
  /** Release year (YYYY) when known — populated by the advanced filter from
   *  iTunes' releaseDate so results can show and be filtered by year. */
  year?: string;
  /** Legal 30-second preview from iTunes. Used as fallback when streamUrl fails. */
  previewUrl?: string;
  /** Internal endpoint that resolves the full track and streams audio bytes. */
  streamUrl?: string;
};

export type User = {
  id: string;
  name: string;
  handle: string;
  isHost?: boolean;
  isSpeaking?: boolean;
  micMuted?: boolean;
};

export type Room = {
  id: string;
  name: string;
  description: string;
  genre: string;
  nowPlaying: string; // Song id
  listeners: number;
  members: User[];
  visibility: "Public" | "Private" | "Friends Only";
};

export const SONGS: Song[] = [
  { id: "s1", title: "Midnight Vessel", artist: "Halcyon", album: "Late Room", durationSec: 214, genre: "Electronic" },
  { id: "s2", title: "Paper Cathedrals", artist: "Neon Choir", album: "Weightless", durationSec: 197, genre: "Indie" },
  { id: "s3", title: "Silver on Glass", artist: "Rue Ivy", album: "Long Amber", durationSec: 243, genre: "Alt-Pop" },
  { id: "s4", title: "Salt & Static", artist: "Ocean Field", album: "Blueprint", durationSec: 258, genre: "Ambient" },
  { id: "s5", title: "Coastline Blur", artist: "Astral Drift", album: "Overtones", durationSec: 189, genre: "Chillhop" },
  { id: "s6", title: "Two Rooms Away", artist: "Lantern Kids", album: "Warm Ceiling", durationSec: 221, genre: "Indie" },
  { id: "s7", title: "Backlit Rain", artist: "Vellichor", album: "Cerulean", durationSec: 265, genre: "Electronic" },
  { id: "s8", title: "Kite String", artist: "Rue Ivy", album: "Long Amber", durationSec: 202, genre: "Alt-Pop" },
  { id: "s9", title: "Slow Traffic", artist: "Cassette Sun", album: "Held Breath", durationSec: 231, genre: "R&B" },
  { id: "s10", title: "The Long Way Home", artist: "Marlowe", album: "Departures", durationSec: 274, genre: "Folk" },
  { id: "s11", title: "Northlight", artist: "Foxglove", album: "Cardinal", durationSec: 208, genre: "Indie" },
  { id: "s12", title: "Peach Static", artist: "Halcyon", album: "Late Room", durationSec: 194, genre: "Electronic" },
  { id: "s13", title: "Runner's Weather", artist: "Panorama", album: "Wildfields", durationSec: 226, genre: "Alt-Pop" },
  { id: "s14", title: "Almost Ceremony", artist: "Neon Choir", album: "Weightless", durationSec: 245, genre: "Indie" },
  { id: "s15", title: "Hotel Lights", artist: "Cassette Sun", album: "Held Breath", durationSec: 219, genre: "R&B" },
  { id: "s16", title: "The Blue Hour", artist: "Vellichor", album: "Cerulean", durationSec: 253, genre: "Ambient" },
];

export function songById(id: string): Song {
  return SONGS.find((s) => s.id === id) ?? SONGS[0];
}

const NAMES = [
  "Ada Lovelace",
  "Milo Park",
  "Sena Ito",
  "Kai Ferrero",
  "Nia Okoro",
  "Rio Bexley",
  "Lena Vasquez",
  "Ori Halim",
  "Juno Sato",
  "Ren Aoki",
  "Vera March",
  "Zaid Karim",
  "Ines Duarte",
  "Otto Lang",
  "Mira Cole",
  "Jules Winter",
  "Ada Sun",
  "Theo Rive",
];

export const USERS: User[] = NAMES.map((name, i) => ({
  id: `u${i + 1}`,
  name,
  handle: name.toLowerCase().replace(/\s+/g, "."),
}));

export function userById(id: string): User {
  return USERS.find((u) => u.id === id) ?? USERS[0];
}

export const ROOMS: Room[] = [
  {
    id: "r1",
    name: "Late Room 3AM",
    description: "Slow electronic for the last shift.",
    genre: "Electronic",
    nowPlaying: "s1",
    listeners: 42,
    members: [
      { ...USERS[0], isHost: true, isSpeaking: true },
      { ...USERS[1], isSpeaking: false },
      { ...USERS[2], micMuted: true },
      { ...USERS[3] },
      { ...USERS[4] },
      { ...USERS[5] },
      { ...USERS[6] },
    ],
    visibility: "Public",
  },
  {
    id: "r2",
    name: "Indie Reading Room",
    description: "Quiet corners and quiet chords.",
    genre: "Indie",
    nowPlaying: "s6",
    listeners: 28,
    members: [
      { ...USERS[7], isHost: true },
      { ...USERS[8], isSpeaking: true },
      { ...USERS[9] },
      { ...USERS[10] },
    ],
    visibility: "Public",
  },
  {
    id: "r3",
    name: "Golden Hour",
    description: "Sunset alt-pop, one repeat play.",
    genre: "Alt-Pop",
    nowPlaying: "s8",
    listeners: 61,
    members: [
      { ...USERS[11], isHost: true, isSpeaking: true },
      { ...USERS[12] },
      { ...USERS[13] },
      { ...USERS[14] },
      { ...USERS[15] },
    ],
    visibility: "Public",
  },
  {
    id: "r4",
    name: "Runner's Weather",
    description: "Warm-up. Interval. Cool-down.",
    genre: "Alt-Pop",
    nowPlaying: "s13",
    listeners: 19,
    members: [
      { ...USERS[16], isHost: true },
      { ...USERS[17] },
      { ...USERS[0] },
    ],
    visibility: "Friends Only",
  },
  {
    id: "r5",
    name: "Ambient Study",
    description: "Long forms, low lights.",
    genre: "Ambient",
    nowPlaying: "s16",
    listeners: 87,
    members: [
      { ...USERS[2], isHost: true },
      { ...USERS[3], isSpeaking: true },
      { ...USERS[4] },
      { ...USERS[5] },
      { ...USERS[6] },
      { ...USERS[7] },
      { ...USERS[8] },
      { ...USERS[9] },
    ],
    visibility: "Public",
  },
  {
    id: "r6",
    name: "Held Breath Club",
    description: "Slow R&B, sofa hours only.",
    genre: "R&B",
    nowPlaying: "s9",
    listeners: 33,
    members: [
      { ...USERS[10], isHost: true, isSpeaking: true },
      { ...USERS[11] },
      { ...USERS[12] },
      { ...USERS[13] },
    ],
    visibility: "Public",
  },
];

export function roomById(id: string): Room {
  return ROOMS.find((r) => r.id === id) ?? ROOMS[0];
}

export const GENRES = ["All", "Electronic", "Indie", "Alt-Pop", "Ambient", "R&B", "Chillhop", "Folk"] as const;

export type ChatMessage = {
  id: string;
  userId: string;
  text?: string;
  emoji?: string;
  system?: string;
  timeAgo: string;
};

export const INITIAL_CHAT: ChatMessage[] = [
  { id: "c1", userId: "u1", system: "Ada Lovelace started the room.", timeAgo: "12m" },
  { id: "c2", userId: "u2", text: "this transition is so clean", timeAgo: "8m" },
  { id: "c3", userId: "u3", emoji: "🔥", timeAgo: "8m" },
  { id: "c4", userId: "u4", text: "queueing something after this", timeAgo: "6m" },
  { id: "c5", userId: "u5", text: "the bass at 1:22 is unreal", timeAgo: "4m" },
  { id: "c6", userId: "u1", text: "you can suggest a song from the queue panel", timeAgo: "3m" },
  { id: "c7", userId: "u6", emoji: "🫶", timeAgo: "2m" },
  { id: "c8", userId: "u2", text: "who is the artist again?", timeAgo: "1m" },
];

export const QUEUE_IDS = ["s2", "s5", "s10", "s7", "s13"];
export const SUGGESTED_IDS = ["s14", "s11"];
