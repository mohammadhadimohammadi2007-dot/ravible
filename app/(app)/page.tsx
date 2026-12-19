import Link from "next/link";
import {
  AudioWaveform,
  Radio as RadioIcon,
  ChevronRight,
  Heart,
  ListMusic,
  Music,
  Play,
  Plus,
  Sparkles,
  User,
} from "lucide-react";
import { headers } from "next/headers";
import { and, desc, eq, sql } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { detectRegion } from "@/lib/geo";
import { RoomCard, type ApiRoom } from "@/components/room-card";
import { CoverArt } from "@/components/cover-art";
import { ArtistThumb } from "@/components/artist-thumb";
import { PlaylistCover } from "@/components/playlist-cover";
import { STATIONS } from "@/lib/radio";
import { collectionsForRegion } from "@/lib/collections";
import { HomeHero, InfoCards } from "@/components/home/hero-card";
import { GetAppBanner } from "@/components/home/get-app-banner";
import { PlayTile, PrewarmHomeSongs } from "@/components/home/play-tile";
import { Rail } from "@/components/home/rail";
import { firstName as extractFirstName, playlistTitle } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type Vibe = {
  slug: string;
  title: string;
  subtitle: string;
  icon: string;
  gradient: string;
  imageUrl: string | null;
};

/**
 * Fallback vibes used when the database doesn't have any yet (fresh install
 * / local dev). These match the design's 10-tile shelf and each one lands
 * on `/search?q=<slug>` so the click still does something useful. When the
 * `vibes` table is populated on production, the DB rows take over.
 */
/**
 * Song suggestion pools, one per audience region (see `detectRegion`). The
 * row lands on these when the listener has liked nothing yet, and they're
 * also blended in behind a signed-in listener's own likes. A click routes
 * through the standard playTrack pipeline, which resolves the track live via
 * `/api/tracks/stream?q=<title>+<artist>` (yt-dlp → Audius → SoundCloud).
 * Nothing here is fetched at build time.
 */
type SeedSong = { id: string; title: string; artist: string; album: string };

const FALLBACK_SONGS_INTL: SeedSong[] = [
  { id: "seed:after-hours",     title: "After Hours",     artist: "The Weeknd",          album: "After Hours" },
  { id: "seed:505",             title: "505",             artist: "Arctic Monkeys",      album: "Favourite Worst Nightmare" },
  { id: "seed:pink-white",      title: "Pink + White",    artist: "Frank Ocean",         album: "Blonde" },
  { id: "seed:borderline",      title: "Borderline",      artist: "Tame Impala",         album: "The Slow Rush" },
  { id: "seed:no-surprises",    title: "No Surprises",    artist: "Radiohead",           album: "OK Computer" },
  { id: "seed:sweater-weather", title: "Sweater Weather", artist: "The Neighbourhood",   album: "I Love You." },
  { id: "seed:ykwim",           title: "YKWIM?",          artist: "Yot Club",            album: "YKWIM?" },
  { id: "seed:all-over-her",    title: "i was all over her", artist: "salvia palth",     album: "melanchole" },
];

// Persian-audience pool — iconic + current Iranian pop that resolves well
// on the streaming backend (all present on YouTube, reachable via the xray
// sidecar from the VPS).
const FALLBACK_SONGS_IR: SeedSong[] = [
  { id: "seed:ir-behet-ghol",   title: "Behet Ghol Midam",  artist: "Mohsen Yeganeh",     album: "" },
  { id: "seed:ir-baroon",       title: "Baroon Baroone",    artist: "Sirvan Khosravi",    album: "" },
  { id: "seed:ir-chera-rafti",  title: "Chera Rafti",       artist: "Homayoun Shajarian", album: "" },
  { id: "seed:ir-shabzadeh",    title: "Shabzadeh",         artist: "Ebi",                album: "" },
  { id: "seed:ir-do-panjere",   title: "Do Panjere",        artist: "Googoosh",           album: "" },
  { id: "seed:ir-zendani",      title: "Zendani",           artist: "Mohsen Chavoshi",    album: "" },
  { id: "seed:ir-vaysa-donya",  title: "Vaysa Donya",       artist: "Reza Sadeghi",       album: "" },
  { id: "seed:ir-gerye-nakon",  title: "Gerye Nakon",       artist: "Ali Yasini",         album: "" },
];

// Turkish-audience pool — iconic + current Turkish pop/rock that resolves
// well on the streaming backend (all present on YouTube, reachable via the
// xray sidecar from the VPS).
const FALLBACK_SONGS_TR: SeedSong[] = [
  { id: "seed:tr-kuzu-kuzu",   title: "Kuzu Kuzu",          artist: "Tarkan",         album: "" },
  { id: "seed:tr-firuze",      title: "Firuze",             artist: "Sezen Aksu",     album: "" },
  { id: "seed:tr-everyway",    title: "Everyway That I Can", artist: "Sertab Erener",  album: "" },
  { id: "seed:tr-senden",      title: "Senden Daha Güzel",  artist: "Duman",          album: "" },
  { id: "seed:tr-cambaz",      title: "Cambaz",             artist: "mor ve ötesi",   album: "" },
  { id: "seed:tr-vaziyetler",  title: "Vaziyetler",         artist: "Sıla",           album: "" },
  { id: "seed:tr-papatya",     title: "Papatya",            artist: "Teoman",         album: "" },
  { id: "seed:tr-cevapsiz",    title: "Cevapsız Sorular",   artist: "maNga",          album: "" },
];

/** Suggested artists per region — shown to a listener who follows nobody. */
const SUGGESTED_ARTISTS_INTL: { slug: string; name: string }[] = [
  { slug: "the-weeknd",       name: "The Weeknd" },
  { slug: "arctic-monkeys",   name: "Arctic Monkeys" },
  { slug: "tame-impala",      name: "Tame Impala" },
  { slug: "frank-ocean",      name: "Frank Ocean" },
  { slug: "sza",              name: "SZA" },
  { slug: "billie-eilish",    name: "Billie Eilish" },
];

const SUGGESTED_ARTISTS_IR: { slug: string; name: string }[] = [
  { slug: "mohsen-yeganeh",     name: "Mohsen Yeganeh" },
  { slug: "sirvan-khosravi",    name: "Sirvan Khosravi" },
  { slug: "homayoun-shajarian", name: "Homayoun Shajarian" },
  { slug: "ebi",                name: "Ebi" },
  { slug: "googoosh",           name: "Googoosh" },
  { slug: "mohsen-chavoshi",    name: "Mohsen Chavoshi" },
];

const SUGGESTED_ARTISTS_TR: { slug: string; name: string }[] = [
  { slug: "tarkan",       name: "Tarkan" },
  { slug: "sezen-aksu",   name: "Sezen Aksu" },
  { slug: "duman",        name: "Duman" },
  { slug: "mor-ve-otesi", name: "mor ve ötesi" },
  { slug: "sila",         name: "Sıla" },
  { slug: "teoman",       name: "Teoman" },
];

// `imageUrl` points at a same-origin photo under /public/radio (the only
// photographic assets checked in). It rides the same TLS session as the page,
// so it loads where fonts.googleapis and the like are throttled. Each vibe
// takes the scene that best matches its mood; a few reuse one, which the
// per-vibe gradient overlay re-tints so the row still reads as distinct. Real
// DB vibes (with their own image_url) take over once the `vibes` table is
// populated — this only backs the fresh-install fallback.
const FALLBACK_VIBES: Vibe[] = [
  { slug: "chill",    title: "Chill",     subtitle: "Ambient, unhurried.", icon: "🌙", gradient: "from-slate-800 via-indigo-900 to-slate-900",   imageUrl: "/radio/sunset-bedroom.webp" },
  { slug: "focus",    title: "Focus",     subtitle: "Deep work, no distractions.", icon: "💡", gradient: "from-amber-900 via-orange-800 to-yellow-900",  imageUrl: "/radio/coding-desk.webp" },
  { slug: "workout",  title: "Workout",   subtitle: "Don't stop.", icon: "🏋️", gradient: "from-red-900 via-rose-900 to-pink-900",       imageUrl: "/radio/dj-club.webp" },
  { slug: "happy",    title: "Happy",     subtitle: "Pure serotonin, on shuffle.", icon: "🌅", gradient: "from-orange-700 via-pink-700 to-rose-600",     imageUrl: "/radio/main.webp" },
  { slug: "sad",      title: "Sad",       subtitle: "Slow songs for slow evenings.", icon: "🌧️", gradient: "from-blue-900 via-slate-800 to-indigo-950",   imageUrl: "/radio/rainy-window.webp" },
  { slug: "party",    title: "Party",     subtitle: "Move the room.", icon: "🪩", gradient: "from-fuchsia-700 via-purple-700 to-pink-600",  imageUrl: "/radio/dj-club.webp" },
  { slug: "romance",  title: "Romance",   subtitle: "Songs for two.",  icon: "💕", gradient: "from-rose-700 via-pink-700 to-red-800",        imageUrl: "/radio/sunset-bedroom.webp" },
  { slug: "late-night", title: "Late Night", subtitle: "For the small hours.", icon: "🌌", gradient: "from-slate-900 via-indigo-900 to-purple-900", imageUrl: "/radio/starry-night.webp" },
  { slug: "study",    title: "Study",     subtitle: "Quiet focus for long reads.", icon: "📚", gradient: "from-emerald-800 via-teal-800 to-cyan-900",    imageUrl: "/radio/coding-desk.webp" },
  { slug: "gaming",   title: "Gaming",    subtitle: "High-energy, no lyrics in the way.", icon: "🎮", gradient: "from-violet-900 via-purple-800 to-fuchsia-900", imageUrl: "/radio/cafe.webp" },
];

/**
 * The `/` route is one page now, personalised where a session exists and
 * gracefully generic where it doesn't. Guests see the whole shell — hero,
 * vibes, live rooms, radios — with sign-in prompts replacing the "your"
 * shelves. The design brief was explicit that even a signed-out visitor
 * should land on this screen, not a marketing splash.
 */
export default async function HomePage() {
  const user = await currentUser();
  const firstName = user ? extractFirstName(user.name) || user.name : "there";

  // Audience region drives which suggestion pools we show — an Iranian /
  // Persian visitor gets Persian songs + artists, a Turkish visitor gets the
  // Turkish set, everyone else gets the international (English) set. GeoIP
  // first, browser language as fallback.
  const region = await detectRegion(await headers());
  const songPool =
    region === "ir"
      ? FALLBACK_SONGS_IR
      : region === "tr"
        ? FALLBACK_SONGS_TR
        : FALLBACK_SONGS_INTL;
  const artistPool =
    region === "ir"
      ? SUGGESTED_ARTISTS_IR
      : region === "tr"
        ? SUGGESTED_ARTISTS_TR
        : SUGGESTED_ARTISTS_INTL;

  // Featured "default playlists" the site offers everyone, region-aware — a
  // Persian visitor is shown Radio Abi and other Iranian sets, etc. These are
  // resolved live by /api/collections/[slug], so they need no DB rows.
  const featuredCollections = collectionsForRegion(region);

  const memberCount = sql<number>`(
    SELECT COUNT(*)::int FROM ${tables.roomMembers}
    WHERE ${tables.roomMembers.roomId} = ${tables.rooms.id}
      AND ${tables.roomMembers.leftAt} IS NULL
  )`;

  // The five data pulls we need for the home shelves. Each is best-effort
  // and returns an empty list on error so a partial database or a partial
  // migration can't blank the whole page.
  const [
    continueRows,
    likedCount,
    followedArtists,
    userPlaylists,
    liveRoomsRows,
    vibes,
  ] = await Promise.all([
    // Continue listening — a mix of what the listener recently liked and
    // what they last played. On a guest, empty; the row falls back to
    // "New here" tiles.
    user
      ? db
          .select({
            id: tables.tracks.id,
            title: tables.tracks.title,
            artist: tables.tracks.artist,
            album: tables.tracks.album,
            artworkUrl: tables.tracks.artworkUrl,
          })
          .from(tables.likes)
          .innerJoin(tables.tracks, eq(tables.tracks.id, tables.likes.trackId))
          .where(eq(tables.likes.userId, user.id))
          .orderBy(desc(tables.likes.createdAt))
          .limit(10)
      : [],
    // Only feeds the Liked Songs tile's count. It was a row fetch capped at
    // 12, so anyone with more likes than that read "12 songs".
    user
      ? db
          .select({ n: sql<number>`count(*)::int` })
          .from(tables.likes)
          .where(eq(tables.likes.userId, user.id))
          .then((r) => r[0]?.n ?? 0)
          .catch(() => 0)
      : 0,
    user
      ? db
          .select({
            slug: tables.artistFollows.artistSlug,
            name: tables.artistFollows.displayName,
            image: tables.artists.image,
          })
          .from(tables.artistFollows)
          .leftJoin(
            tables.artists,
            eq(tables.artists.slug, tables.artistFollows.artistSlug),
          )
          .where(eq(tables.artistFollows.userId, user.id))
          .orderBy(desc(tables.artistFollows.followedAt))
          .limit(16)
      : [],
    user
      ? db
          .select({
            id: tables.playlists.id,
            name: tables.playlists.name,
            coverData: tables.playlists.coverData,
            coverSeed: tables.playlists.coverSeed,
            trackCount: sql<number>`(
              SELECT COUNT(*)::int FROM ${tables.playlistTracks}
              WHERE ${tables.playlistTracks.playlistId} = ${tables.playlists.id}
            )`,
          })
          .from(tables.playlists)
          .where(eq(tables.playlists.ownerId, user.id))
          .orderBy(desc(tables.playlists.updatedAt))
          .limit(8)
      : [],
    (async () => {
      const rows = await db
        .select({
          id: tables.rooms.id,
          slug: tables.rooms.slug,
          name: tables.rooms.name,
          description: tables.rooms.description,
          genre: tables.rooms.genre,
          coverSeed: tables.rooms.coverSeed,
          visibility: tables.rooms.visibility,
          isPlaying: tables.rooms.isPlaying,
          ownerHandle: tables.users.handle,
          ownerName: tables.users.name,
          nowPlayingTitle: tables.tracks.title,
          nowPlayingArtist: tables.tracks.artist,
          memberCount,
        })
        .from(tables.rooms)
        .innerJoin(tables.users, eq(tables.users.id, tables.rooms.ownerId))
        .leftJoin(
          tables.tracks,
          eq(tables.tracks.id, tables.rooms.nowPlayingTrackId),
        )
        .where(
          and(
            eq(tables.rooms.visibility, "public"),
            eq(tables.rooms.kind, "room"),
          ),
        )
        .orderBy(desc(tables.rooms.updatedAt))
        .limit(30);
      rows.sort((a, b) => {
        if (b.memberCount !== a.memberCount) return b.memberCount - a.memberCount;
        return Number(b.isPlaying) - Number(a.isPlaying);
      });
      return rows.slice(0, 8) as ApiRoom[];
    })().catch(() => [] as ApiRoom[]),
    (async () => {
      try {
        const rows = await db.execute<{
          slug: string;
          title: string;
          subtitle: string;
          icon: string;
          gradient: string;
          image_url: string | null;
        }>(sql`
          SELECT slug, title, subtitle, icon, gradient, image_url
          FROM ${tables.vibes}
          WHERE visibility = 'public'
          ORDER BY position, slug
          LIMIT 12
        `);
        return rows.map<Vibe>((r) => ({
          slug: r.slug,
          title: r.title,
          subtitle: r.subtitle,
          icon: r.icon,
          gradient: r.gradient,
          imageUrl: r.image_url,
        }));
      } catch {
        return [];
      }
    })(),
  ]);

  const shelfVibes = vibes.length > 0 ? vibes : FALLBACK_VIBES;

  // One line, the same one the tab title and sign-in page use. The hero had
  // its own two variants ("Same music. More people." / "Everyone still here
  // after midnight…"), so the product described itself three different ways.
  const heroSubtitle = "Same room. Same song. Same second.";

  return (
    <div className="space-y-8 pb-8">

      <GetAppBanner />
      <HomeHero
        greeting={greeting()}
        name={user ? firstName : "friend"}
        subtitle={heroSubtitle}
        guest={!user}
      />

      {/* Live rooms row — real public rooms, or an invitation to start one. */}
      <Shelf title="Live on Ravible" action={{ href: "/rooms", label: "See all" }}>
        <Rail>
          {liveRoomsRows.map((room) => (
            <div
              key={room.id}
              className="w-[280px] sm:w-[320px] shrink-0 snap-start"
            >
              <RoomCard room={room} />
            </div>
          ))}
          {/* Honest empty state. This used to fill the row with invented
              rooms — "Café Noir", a LIVE badge, 27 members, a verified tick —
              none of which existed, so a visitor who tapped Join found an
              empty Rooms page. */}
          {liveRoomsRows.length === 0 && (
            <Link
              href="/rooms"
              className="w-[280px] sm:w-[320px] shrink-0 snap-start rounded-2xl border border-dashed border-white/[0.12] bg-white/[0.02] p-5 flex flex-col justify-center gap-1.5 hover:border-iris-400/40 transition-colors group"
            >
              <div className="text-[15px] text-pearl-50 font-medium">No rooms live right now</div>
              <div className="text-[12.5px] text-pearl-400 leading-relaxed">
                Start one and invite friends — everyone hears the same song at the same second.
              </div>
              <span className="mt-2 inline-flex items-center gap-1 text-[12.5px] text-iris-300 group-hover:text-iris-200">
                <Plus size={13} /> Start a room
              </span>
            </Link>
          )}
        </Rail>
      </Shelf>

      <InfoCards />

      {/* Signed-in listener with likes → their own "Liked Songs" row, each
          tile playing on click (the whole tile is the play button; it does NOT
          navigate to the liked-songs page — "See all" is the only link out).
          Guest / fresh account → a region-tailored "Songs you might like"
          suggestion row instead, so the shelf is never empty. Both use the
          same PlayTile pipeline, which resolves the stream live on click. */}
      {(() => {
        const hasLikes = !!user && continueRows.length > 0;
        const liked = continueRows.map((t) => ({
          id: t.id,
          title: t.title,
          artist: t.artist,
          album: t.album ?? "",
          artworkUrl: t.artworkUrl ?? undefined,
          durationSec: 0,
          genre: "",
        }));
        const pool = songPool.map((t) => ({
          id: t.id,
          title: t.title,
          artist: t.artist,
          album: t.album,
          artworkUrl: undefined as string | undefined,
          durationSec: 0,
          genre: "",
        }));
        const songs = hasLikes ? liked : pool;
        return (
          <Shelf
            title={hasLikes ? "Liked Songs" : "Songs you might like"}
            icon={hasLikes ? <Heart size={18} /> : undefined}
            action={
              hasLikes
                ? { href: "/library/liked", label: "See all" }
                : { href: "/search", label: "See all" }
            }
          >
            <PrewarmHomeSongs songs={songs} />
            <Rail>
              {songs.map((song) => (
                <PlayTile key={song.id} song={song} />
              ))}
            </Rail>
          </Shelf>
        );
      })()}

      {/* Vibes rail — decorative editorial tiles with gradients. Same UX as
          the search page's browse rail, resized down to fit a shelf row. */}
      <Shelf title="Vibes" icon={<AudioWaveform size={18} />} action={{ href: "/search", label: "See all" }}>
        <Rail>
          {shelfVibes.map((v) => (
            <Link
              key={v.slug}
              href={`/vibes/${encodeURIComponent(v.slug)}`}
              className={`w-[140px] sm:w-[160px] shrink-0 snap-start relative aspect-square rounded-xl overflow-hidden bg-gradient-to-br ${v.gradient} group`}
            >
              {v.imageUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  // Same-origin assets (/radio/*.webp fallbacks) load direct;
                  // only external DB image_urls go through the proxy, which is
                  // there to dodge referrer checks / regional blocks.
                  src={
                    v.imageUrl.startsWith("/")
                      ? v.imageUrl
                      : `/api/image-proxy?u=${encodeURIComponent(v.imageUrl)}`
                  }
                  alt=""
                  className="absolute inset-0 h-full w-full object-cover opacity-90 group-hover:opacity-100 transition-opacity"
                  referrerPolicy="no-referrer"
                  loading="lazy"
                />
              )}
              <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/30 to-transparent" />
              <div className="absolute left-3 bottom-3 right-3">
                <div className="text-[14px] font-medium text-white drop-shadow-sm leading-tight">
                  {v.title}
                </div>
                {v.subtitle && (
                  <div className="mt-0.5 text-[11px] text-white/80 line-clamp-2 leading-snug drop-shadow-sm">
                    {v.subtitle}
                  </div>
                )}
              </div>
            </Link>
          ))}
        </Rail>
      </Shelf>

      {/* Made for you — the site's own default playlists, region-tailored
          (Radio Abi & co. for a Persian visitor). Everyone sees these, signed
          in or not; each links to /collections/<slug>, whose tracklist is
          resolved live from iTunes. Kept separate from "Your Playlists" so a
          guest's row is never mislabelled as things they own. */}
      <Shelf
        title="Made for you"
        icon={<Sparkles size={18} />}
        action={{ href: "/search", label: "See all" }}
      >
        <Rail>
          {featuredCollections.map((c) => (
            <Link
              key={c.slug}
              href={`/collections/${encodeURIComponent(c.slug)}`}
              className="w-[140px] sm:w-[160px] shrink-0 snap-start group"
            >
              <div
                className={`relative aspect-square rounded-xl overflow-hidden bg-gradient-to-br ${c.gradient}`}
              >
                <div className="absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-transparent" />
                {/* Typographic cover instead of a corner emoji: these tiles
                    have no artwork, and a flat gradient with a tiny emoji
                    looked unfinished next to the photo tiles around it. The
                    rest of the UI uses line icons, not emoji. */}
                <div className="absolute inset-x-3 top-3 font-display font-semibold text-white/90 text-[19px] sm:text-[21px] leading-[1.05] tracking-tight line-clamp-3 drop-shadow-sm">
                  {c.title}
                </div>
                <div className="absolute inset-0 pointer-events-none grain opacity-20" />
                {/* Identical play affordance to the PlayTile / song cards:
                    same size, same white pill, same reveal + scale-in. */}
                <span
                  aria-hidden
                  style={{ "--reveal-off": "scale(0.9)" } as React.CSSProperties}
                  className="absolute bottom-2 right-2 h-9 w-9 grid place-items-center rounded-full bg-white/95 text-ink-950 shadow-lg reveal"
                >
                  <Play size={14} fill="currentColor" />
                </span>
              </div>
              <div className="mt-2 text-[13px] text-pearl-50 truncate leading-tight">
                {c.title}
              </div>
              <div className="text-[11.5px] text-pearl-500 truncate">
                {c.subtitle}
              </div>
            </Link>
          ))}
        </Rail>
      </Shelf>

      {/* Your playlists — includes a Create tile at the end. Liked songs is
          auto-prepended as the "hearted" shortcut. Signed-in only: for a
          guest the row was a lone "Create Playlist" tile under a heading
          claiming playlists they don't have. */}
      {user && (
      <Shelf
        title="Your Playlists"
        icon={<Music size={18} />}
        action={{ href: "/library/playlists", label: "See all" }}
      >
        <Rail>
          {user && (
            <LikedTile count={likedCount} />
          )}
          {userPlaylists.map((p) => (
            <Link
              key={p.id}
              href={`/playlists/${p.id}`}
              className="w-[140px] sm:w-[160px] shrink-0 snap-start group"
            >
              <PlaylistCover
                name={p.name}
                seed={p.coverSeed}
                dataUrl={p.coverData}
                size={160}
                rounded="rounded-xl"
                className="!w-full !h-auto aspect-square"
              />
              <div className="mt-2 text-[13px] text-pearl-50 truncate leading-tight">
                {playlistTitle(p.name)}
              </div>
              <div className="text-[11.5px] text-pearl-500 truncate">
                {p.trackCount} {p.trackCount === 1 ? "song" : "songs"}
              </div>
            </Link>
          ))}
          <Link
            href="/library/playlists/new"
            className="w-[140px] sm:w-[160px] shrink-0 snap-start group"
          >
            <div className="aspect-square rounded-xl border border-dashed border-white/[0.12] bg-white/[0.02] grid place-items-center text-pearl-400 group-hover:border-iris-400/40 group-hover:text-iris-300 transition-colors">
              <div className="flex flex-col items-center gap-1.5">
                <Plus size={20} />
                <span className="text-[11px]">Create Playlist</span>
              </div>
            </div>
          </Link>
        </Rail>
      </Shelf>
      )}

      {/* Followed artists — circular rail. Someone who follows nobody (guest
          or fresh account) gets suggestions, and the heading says so rather
          than calling a stock list "Your Artists". */}
      <Shelf
        title={followedArtists.length > 0 ? "Your Artists" : "Artists to follow"}
        icon={<User size={18} />}
        action={
          followedArtists.length > 0
            ? { href: "/library/artists", label: "See all" }
            : { href: "/search", label: "Find more" }
        }
      >
        <Rail>
          {/* A listener who already follows artists sees those; anyone who
              follows nobody (guest or fresh account) gets a region-tailored
              suggestion set — Persian artists for an Iranian visitor, the
              international set otherwise. "Add More" always closes the row. */}
          {(followedArtists.length > 0
            ? followedArtists
            : artistPool.map((a) => ({ ...a, image: null }))
          ).map((a) => (
            <ArtistThumb
              key={a.slug}
              slug={a.slug}
              name={a.name}
              initialImage={a.image}
            />
          ))}
          <Link
            href="/search"
            className="w-[130px] sm:w-[150px] shrink-0 snap-start text-center group"
          >
            <div className="mx-auto h-[112px] w-[112px] sm:h-[128px] sm:w-[128px] rounded-full border border-dashed border-white/[0.14] bg-white/[0.02] grid place-items-center text-pearl-400 group-hover:border-iris-400/40 group-hover:text-iris-300 transition-colors">
              <Plus size={20} />
            </div>
            <div className="mt-2 text-[12.5px] text-pearl-100">Add More</div>
          </Link>
        </Rail>
      </Shelf>

      {/* Default radios — synthesized from the STATIONS catalogue. Cards are
          gradient chips matching the design's colored tile row. */}
      <Shelf title="Default Radios" icon={<RadioIcon size={18} />} action={{ href: "/radio", label: "See all" }}>
        <Rail>
          {STATIONS.map((s) => (
            <Link
              key={s.id}
              href="/radio"
              className="w-[200px] sm:w-[220px] shrink-0 snap-start rounded-xl relative overflow-hidden border border-white/[0.06] group"
              // Gradient only as the no-photo fallback. Behind a photo it
              // bled through the anti-aliased rounded edge as a thin coloured
              // rim, a different colour on every card.
              style={{
                background: s.imageUrl
                  ? "#0B0714"
                  : `linear-gradient(135deg, ${s.vibe.from} 0%, ${s.vibe.via} 60%, ${s.vibe.to} 100%)`,
              }}
            >
              {/* Banner photo — same-origin webp under /public/radio. Falls
                  back to the station's vibe gradient if it fails to load. */}
              {s.imageUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={s.imageUrl}
                  alt=""
                  aria-hidden
                  loading="lazy"
                  className="absolute inset-0 h-full w-full object-cover opacity-90 group-hover:opacity-100 group-hover:scale-[1.03] transition duration-500"
                />
              )}
              {/* Solid bottom scrim carries the text — a single clean gradient
                  reads far better than per-line drop-shadows, which stacked
                  into a glitchy halo around the letters. */}
              <div className="absolute inset-x-0 bottom-0 h-3/5 bg-gradient-to-t from-black/90 via-black/55 to-transparent pointer-events-none" />
              <div className="relative flex flex-col justify-end h-[112px] sm:h-[120px] p-3">
                <div className="text-[14px] font-semibold text-white leading-tight truncate">
                  {s.name}
                </div>
                <div className="text-[11px] text-white/80 truncate">
                  {s.tagline}
                </div>
              </div>
            </Link>
          ))}
        </Rail>
      </Shelf>


    </div>
  );
}

/* ═══════ Small helpers ══════════════════════════════════════════════ */


function Shelf({
  title,
  icon,
  iconAfter,
  action,
  children,
}: {
  title: string;
  /** Small glyph rendered to the LEFT of the title (design mock). */
  icon?: React.ReactNode;
  /** Small glyph rendered to the RIGHT of the title (e.g. the live antenna). */
  iconAfter?: React.ReactNode;
  action?: { href: string; label: string };
  children: React.ReactNode;
}) {
  // The shelf shifts right of the sidebar by a small extra indent on lg+
  // ONLY — the hero, search box and info cards stay at the parent's padded
  // left so they read as "full-width top of page". Header (h2) and Rail
  // both live inside this indented section, so they end up on the same
  // vertical line as each other while sitting further from the sidebar
  // than the hero above them.
  return (
    <section className="pl-4 sm:pl-6 lg:pl-0">
      <div className="mb-3 flex items-end justify-between gap-4">
        <h2 className="flex items-center gap-2 font-display font-semibold tracking-tight text-fg-strong text-[19px] sm:text-[22px] leading-none">
          {icon && <span className="shrink-0 text-iris-300 grid place-items-center">{icon}</span>}
          {title}
          {iconAfter && <span className="shrink-0 text-blush-300 grid place-items-center">{iconAfter}</span>}
        </h2>
        {action && (
          <Link
            href={action.href}
            className="inline-flex items-center gap-1 text-[12px] text-pearl-400 hover:text-pearl-100 transition-colors shrink-0"
          >
            {action.label}
            <ChevronRight size={13} />
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}


function ShelfTile({
  href,
  cover,
  title,
  subtitle,
  playOverlay,
}: {
  href: string;
  cover: React.ReactNode;
  title: string;
  subtitle: string;
  playOverlay?: boolean;
}) {
  return (
    <Link
      href={href}
      className="w-[140px] sm:w-[160px] shrink-0 snap-start group"
    >
      <div className="relative rounded-xl overflow-hidden">
        {cover}
        {playOverlay && (
          <span
            aria-hidden
            className="absolute bottom-2 right-2 h-8 w-8 grid place-items-center rounded-full bg-white/95 text-ink-950 shadow-md opacity-0 group-hover:opacity-100 transition-opacity"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5v14l11-7z" />
            </svg>
          </span>
        )}
      </div>
      <div className="mt-2 text-[13px] text-pearl-50 truncate leading-tight">
        {title}
      </div>
      <div className="text-[11.5px] text-pearl-500 truncate">{subtitle}</div>
    </Link>
  );
}

function LikedTile({ count }: { count: number }) {
  return (
    <Link
      href="/library/liked"
      className="w-[140px] sm:w-[160px] shrink-0 snap-start group"
    >
      <div
        className="aspect-square rounded-xl overflow-hidden grid place-items-center relative"
        style={{
          background:
            "linear-gradient(135deg, #7C5CFF 0%, #A855F7 60%, #EC4899 100%)",
        }}
      >
        <Heart size={40} className="text-white/95 drop-shadow" fill="currentColor" />
      </div>
      <div className="mt-2 text-[13px] text-pearl-50 truncate leading-tight">
        Liked Songs
      </div>
      <div className="text-[11.5px] text-pearl-500 truncate">
        {count} {count === 1 ? "song" : "songs"}
      </div>
    </Link>
  );
}



function greeting() {
  const h = new Date().getHours();
  if (h < 5) return "Still up";
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  if (h < 22) return "Good evening";
  return "Late night";
}
