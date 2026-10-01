/**
 * Shared vocabulary for the advanced song filter (see the filter button next
 * to search / discovery). Kept in one place so the API and the UI can never
 * drift on the allowed keys.
 *
 * How each dimension maps to a real, working query against iTunes:
 *   • country  → iTunes storefront (`country=` param). A genuine catalog
 *                switch — IR returns the Iranian catalogue, JP the Japanese
 *                one, etc.
 *   • language → a search keyword hint + a default storefront when no country
 *                is chosen (Persian → IR, Korean → KR, …). iTunes has no
 *                language field, so this is a best-effort bias, not a hard
 *                filter.
 *   • mood     → keywords appended to the search term (happy → "upbeat feel
 *                good"). Also best-effort — there is no mood metadata upstream.
 *   • decade   → a hard post-filter on iTunes' releaseDate year.
 */

export type FilterOption = { key: string; label: string };

/**
 * Languages. Each carries:
 *   • keyword    — a hint appended to a free-text query (weak signal).
 *   • storefront — the iTunes store to search when no country is chosen.
 *   • roster     — a hand-picked set of well-known artists in that language.
 *
 * The roster is the reliable part: searching iTunes by a real artist name
 * returns that artist's actual catalogue (correct language, clean), instead of
 * the keyword approach that surfaced junk like "Persian Happy Birthday Song".
 * Languages whose storefront already returns the right language (English/
 * German/Russian/Italian) don't need a roster.
 */
export const LANGUAGES: {
  key: string;
  label: string;
  keyword: string;
  storefront: string;
  roster?: string[];
}[] = [
  { key: "any", label: "Any language", keyword: "", storefront: "" },
  {
    key: "persian",
    label: "Persian",
    keyword: "persian",
    storefront: "ir",
    roster: [
      "Ebi", "Googoosh", "Mohsen Yeganeh", "Sirvan Khosravi", "Mohsen Chavoshi",
      "Homayoun Shajarian", "Dariush", "Moein", "Shadmehr Aghili", "Reza Sadeghi",
      "Ali Yasini", "Hamed Homayoun", "Sogand", "Aref", "Xaniar", "Benyamin Bahadori",
      "Mehdi Yarrahi", "Sina Shabankhani", "Garsha Rezaei", "Farzad Farzin",
    ],
  },
  { key: "english", label: "English", keyword: "", storefront: "us" },
  {
    key: "arabic",
    label: "Arabic",
    keyword: "arabic",
    storefront: "sa",
    roster: [
      "Amr Diab", "Fairuz", "Umm Kulthum", "Nancy Ajram", "Elissa",
      "Kadim Al Sahir", "Mohammed Abdu", "Tamer Hosny", "Sherine", "Marwan Khoury",
    ],
  },
  {
    key: "turkish",
    label: "Turkish",
    keyword: "turkish",
    storefront: "tr",
    roster: [
      "Tarkan", "Sezen Aksu", "Sertab Erener", "Murat Boz", "Hadise",
      "Mabel Matiz", "Sıla", "Aleyna Tilki", "Edis", "Kenan Doğulu",
    ],
  },
  {
    key: "spanish",
    label: "Spanish",
    keyword: "latino",
    storefront: "es",
    roster: [
      "Bad Bunny", "Shakira", "Rosalía", "Enrique Iglesias", "Luis Miguel",
      "Karol G", "Manu Chao", "Jesse & Joy", "Rauw Alejandro", "Aitana",
    ],
  },
  {
    key: "french",
    label: "French",
    keyword: "french",
    storefront: "fr",
    roster: [
      "Stromae", "Édith Piaf", "Angèle", "Indila", "Zaz",
      "Christine and the Queens", "Louane", "-M-", "Aya Nakamura", "Julien Doré",
    ],
  },
  {
    key: "korean",
    label: "Korean",
    keyword: "k-pop",
    storefront: "kr",
    roster: [
      "BTS", "BLACKPINK", "IU", "EXO", "TWICE",
      "NewJeans", "Stray Kids", "SEVENTEEN", "aespa", "BIGBANG",
    ],
  },
  {
    key: "japanese",
    label: "Japanese",
    keyword: "j-pop",
    storefront: "jp",
    roster: [
      "YOASOBI", "Kenshi Yonezu", "Official HIGE DANdism", "Utada Hikaru",
      "Aimer", "LiSA", "King Gnu", "Ado", "Vaundy", "Mrs. GREEN APPLE",
    ],
  },
  {
    key: "hindi",
    label: "Hindi",
    keyword: "bollywood",
    storefront: "in",
    roster: [
      "Arijit Singh", "Lata Mangeshkar", "A. R. Rahman", "Shreya Ghoshal",
      "Neha Kakkar", "Kishore Kumar", "Sonu Nigam", "Pritam", "Badshah", "Jubin Nautiyal",
    ],
  },
  { key: "german", label: "German", keyword: "german", storefront: "de" },
  { key: "russian", label: "Russian", keyword: "russian", storefront: "ru" },
  { key: "italian", label: "Italian", keyword: "italian", storefront: "it" },
];

/** iTunes storefronts (ISO-2). "any" lets language / default decide. */
export const COUNTRIES: FilterOption[] = [
  { key: "any", label: "Any country" },
  { key: "us", label: "United States" },
  { key: "gb", label: "United Kingdom" },
  { key: "ir", label: "Iran" },
  { key: "tr", label: "Turkey" },
  { key: "sa", label: "Saudi Arabia" },
  { key: "ae", label: "UAE" },
  { key: "de", label: "Germany" },
  { key: "fr", label: "France" },
  { key: "es", label: "Spain" },
  { key: "it", label: "Italy" },
  { key: "ru", label: "Russia" },
  { key: "in", label: "India" },
  { key: "kr", label: "South Korea" },
  { key: "jp", label: "Japan" },
  { key: "br", label: "Brazil" },
  { key: "mx", label: "Mexico" },
  { key: "ca", label: "Canada" },
  { key: "au", label: "Australia" },
  { key: "se", label: "Sweden" },
];

/**
 * Moods. Reliability comes from `genres`: after fetching, results are kept only
 * when their real iTunes genre (`primaryGenreName`) matches one of these
 * substrings — exact-field filtering, not keyword-in-title guessing. `keyword`
 * is just a short seed for the initial fetch when there's no roster/query. The
 * API relaxes (drops the genre gate) if it would leave too few results.
 */
export const MOODS: {
  key: string;
  label: string;
  emoji: string;
  keyword: string;
  genres: string[];
}[] = [
  { key: "any", label: "Any mood", emoji: "🎧", keyword: "", genres: [] },
  {
    key: "happy",
    label: "Happy",
    emoji: "😊",
    keyword: "happy",
    genres: ["pop", "dance", "funk", "disco", "soul", "k-pop", "reggae", "latin"],
  },
  {
    key: "sad",
    label: "Sad",
    emoji: "😢",
    keyword: "sad",
    genres: ["blues", "singer/songwriter", "folk", "emo", "acoustic"],
  },
  {
    key: "chill",
    label: "Chill",
    emoji: "🌙",
    keyword: "chill",
    genres: ["ambient", "jazz", "new age", "bossa", "easy listening", "chillout", "downtempo", "lo-fi", "lofi"],
  },
  {
    key: "energetic",
    label: "Energetic",
    emoji: "⚡",
    keyword: "workout",
    genres: ["dance", "electronic", "hip-hop/rap", "hip hop", "rock", "metal", "house", "techno", "drum & bass"],
  },
  {
    key: "romantic",
    label: "Romantic",
    emoji: "💗",
    keyword: "love",
    genres: ["r&b/soul", "r&b", "soul", "adult contemporary", "pop"],
  },
  {
    key: "party",
    label: "Party",
    emoji: "🪩",
    keyword: "party",
    genres: ["dance", "hip-hop/rap", "hip hop", "latin", "electronic", "house", "reggaeton", "pop"],
  },
  {
    key: "focus",
    label: "Focus",
    emoji: "🎯",
    keyword: "instrumental",
    genres: ["classical", "ambient", "new age", "soundtrack", "jazz", "instrumental", "piano"],
  },
];

/** Decades: label + [minYear, maxYear] inclusive. `any` = no year filter. */
export const DECADES: { key: string; label: string; min: number; max: number }[] = [
  { key: "any", label: "Any year", min: 0, max: 9999 },
  { key: "2020s", label: "2020s", min: 2020, max: 2029 },
  { key: "2010s", label: "2010s", min: 2010, max: 2019 },
  { key: "2000s", label: "2000s", min: 2000, max: 2009 },
  { key: "1990s", label: "1990s", min: 1990, max: 1999 },
  { key: "1980s", label: "1980s", min: 1980, max: 1989 },
  { key: "older", label: "Before 1980", min: 0, max: 1979 },
];

export type MusicFilters = {
  lang: string;
  country: string;
  mood: string;
  decade: string;
};

export const DEFAULT_FILTERS: MusicFilters = {
  lang: "any",
  country: "any",
  mood: "any",
  decade: "any",
};

/** How many of the four dimensions are set to something other than "any". */
export function activeFilterCount(f: MusicFilters): number {
  return (["lang", "country", "mood", "decade"] as const).filter(
    (k) => f[k] && f[k] !== "any",
  ).length;
}
