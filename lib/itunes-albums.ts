import { proxyJson } from "@/lib/proxy-fetch";

/**
 * Focused iTunes album fetch, shared by the release poller.
 *
 * The artist route (`app/api/artists/[slug]/route.ts`) does a much richer
 * fetch (Wikipedia bio, image, top tracks, fuzzy matching) — this is the
 * lean cousin the background poller uses: resolve the artist by an *exact*
 * name match, then list their albums with the full `releaseDate`. Exact
 * matching is deliberate: a wrong artistId would mint false "new release"
 * notifications, so when we can't confidently match we return null and the
 * poller simply skips that artist this cycle.
 *
 * Every call routes through `proxyJson`, i.e. the same offshore proxy the
 * rest of the app uses on the Iranian VPS, and inherits its timeout.
 */

export type ItunesAlbum = {
  id: string; // "itunes:album:{collectionId}" — matches the artist route
  title: string;
  coverUrl: string | null;
  year: string | null;
  releaseDate: string | null; // full ISO 8601, e.g. "2023-06-09T07:00:00Z"
};

type ItArtist = { artistId?: number; artistName?: string };
type ItAlbum = {
  wrapperType?: string;
  collectionId?: number;
  collectionName?: string;
  artworkUrl100?: string;
  releaseDate?: string;
};

/** Rewrite iTunes' 100×100 thumb URL to a larger square. */
function bumpArtwork(url: string | undefined | null, size = 400): string | null {
  if (!url) return null;
  return url.replace(/\/(\d+)x\1(bb)?(-\d+)?\.(jpg|png|jpeg)/i, `/${size}x${size}bb.$4`);
}

export async function fetchItunesAlbums(
  name: string,
  timeoutMs = 8000,
): Promise<ItunesAlbum[] | null> {
  const term = name.trim();
  if (!term) return null;

  // 1) Resolve the artist id, but only accept an exact (case-insensitive)
  //    name match so we never attribute someone else's album.
  const searchUrl = new URL("https://itunes.apple.com/search");
  searchUrl.searchParams.set("term", term);
  searchUrl.searchParams.set("entity", "musicArtist");
  searchUrl.searchParams.set("limit", "5");
  const search = await proxyJson<{ results: ItArtist[] }>(searchUrl.toString(), { timeoutMs });
  const match = (search?.results ?? []).find(
    (a) => (a.artistName ?? "").toLowerCase() === term.toLowerCase(),
  );
  if (!match?.artistId) return null;

  // 2) List the albums for that id.
  const lookupUrl = new URL("https://itunes.apple.com/lookup");
  lookupUrl.searchParams.set("id", String(match.artistId));
  lookupUrl.searchParams.set("entity", "album");
  lookupUrl.searchParams.set("limit", "50");
  const lookup = await proxyJson<{ results: (ItArtist | ItAlbum)[] }>(lookupUrl.toString(), {
    timeoutMs,
  });
  if (!lookup) return null;

  const albums = (lookup.results ?? []).filter(
    (x): x is ItAlbum =>
      (x as ItAlbum).wrapperType === "collection" && !!(x as ItAlbum).collectionId,
  );

  return albums.map((a) => ({
    id: `itunes:album:${a.collectionId}`,
    title: a.collectionName ?? "Album",
    coverUrl: bumpArtwork(a.artworkUrl100, 400),
    year: a.releaseDate ? a.releaseDate.slice(0, 4) : null,
    releaseDate: a.releaseDate ?? null,
  }));
}
