import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import { eq } from "drizzle-orm";
import {
  Calendar,
  ChevronRight,
  Coffee,
  Disc3,
  Headphones,
  Heart,
  ListMusic,
  MessageCircle,
  Music2,
  Plus,
  Settings,
  Sparkles,
  UserPlus,
  Users,
} from "lucide-react";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { Avatar } from "@/components/avatar";
import { BadgeRow } from "@/components/badge-chip";
import { PlaylistCover } from "@/components/playlist-cover";
import { FollowButton } from "@/components/profile/follow-button";
import { listPublicPlaylistsOf } from "@/lib/playlists";
import { getProfileData, type ProfileActivity, type ProfileFriend } from "@/lib/profile";
import { bannerGradient } from "@/lib/banners";
import { gradientFromSeed } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Public profile at `/profile/[handle]`. The owner sees a rich dashboard —
 * banner, stats, friends, their music & spaces, recent activity, and a
 * listening profile derived from their likes. A visitor sees the public
 * subset plus how many friends they share with the owner. All numbers come
 * from data we actually store (see lib/profile.ts); nothing is invented.
 */
/** "Calix (@calix.am)" in the tab instead of the site-wide home title. */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ handle: string }>;
}): Promise<Metadata> {
  const { handle: rawHandle } = await params;
  const handle = decodeURIComponent(rawHandle).replace(/^@/, "").toLowerCase();
  const row = await db.query.users
    .findFirst({ where: eq(tables.users.handle, handle), columns: { name: true } })
    .catch(() => null);
  return { title: row ? `${row.name} (@${handle})` : "Profile" };
}

export default async function ProfilePage({
  params,
}: {
  params: Promise<{ handle: string }>;
}) {
  const { handle: rawHandle } = await params;
  const handle = decodeURIComponent(rawHandle).replace(/^@/, "").toLowerCase();

  const row = await db.query.users.findFirst({
    where: eq(tables.users.handle, handle),
    columns: {
      id: true,
      handle: true,
      name: true,
      avatarData: true,
      bannerData: true,
      bannerColor: true,
      badges: true,
      createdAt: true,
    },
  });
  if (!row) notFound();

  const me = await currentUser();
  const isSelf = !!me && me.id === row.id;

  const [data, publicPlaylists] = await Promise.all([
    getProfileData(row.id, me?.id ?? null),
    listPublicPlaylistsOf(row.id),
  ]);
  const { counts } = data;

  // Banner: uploaded image wins, then a chosen preset, then a gradient seeded
  // on the handle.
  const [c1, c2, c3] = gradientFromSeed(row.handle);
  const seededBanner = `linear-gradient(135deg, ${c1} 0%, ${c2} 55%, ${c3} 100%)`;
  const bannerBg = row.bannerData
    ? undefined
    : bannerGradient(row.bannerColor) ?? seededBanner;

  const joined = row.createdAt.toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
  });

  return (
    <div className="pb-10 -mt-4 sm:mt-0 space-y-6">
      {/* ── Header card ─────────────────────────────────────────────── */}
      <div className="relative overflow-hidden rounded-3xl card">
        <div
          className="relative h-[150px] sm:h-[200px] w-full"
          style={bannerBg ? { background: bannerBg } : undefined}
        >
          {row.bannerData && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={row.bannerData}
              alt=""
              aria-hidden
              className="absolute inset-0 h-full w-full object-cover"
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-black/40 to-transparent" />
        </div>

        <div className="relative px-5 sm:px-8 pb-6">
          <div className="-mt-14 sm:-mt-16 flex items-end justify-between gap-3 flex-wrap">
            <div className="relative shrink-0 rounded-full ring-4 ring-ink-950">
              <Avatar name={row.name} src={row.avatarData} size={112} className="!rounded-full" />
            </div>
            <div className="pb-1">
              {isSelf ? (
                <Link href="/settings" className="btn btn-ghost text-[12.5px] sm:text-[13px]">
                  <Settings size={14} />
                  Edit profile
                </Link>
              ) : me ? (
                <FollowButton handle={row.handle} initialFollowing={data.isFollowing} />
              ) : (
                <Link href={`/sign-in?next=/profile/${row.handle}`} className="btn btn-primary text-[12.5px]">
                  <UserPlus size={14} />
                  Follow
                </Link>
              )}
            </div>
          </div>

          <div className="mt-4">
            <div className="flex items-center flex-wrap gap-2">
              <h1 className="font-display font-semibold text-pearl-50 text-[26px] sm:text-[30px] leading-tight tracking-tight">
                {row.name}
              </h1>
              {!isSelf && data.isFollower && (
                <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[10.5px] text-pearl-300">
                  Follows you
                </span>
              )}
            </div>
            <div className="mt-0.5 text-[13px] text-pearl-400">@{row.handle}</div>

            {row.badges && (row.badges as string[]).length > 0 && (
              <div className="mt-3">
                <BadgeRow slugs={row.badges as string[]} size="md" />
              </div>
            )}

            {/* Mutual friends line (visitor view). */}
            {!isSelf && me && data.mutualCount > 0 && (
              <div className="mt-3 flex items-center gap-2">
                <div className="flex -space-x-2">
                  {data.mutualFriends.slice(0, 4).map((f) => (
                    <Avatar
                      key={f.id}
                      name={f.name}
                      src={f.avatarData}
                      size={22}
                      className="!rounded-full ring-2 ring-ink-950"
                    />
                  ))}
                </div>
                <span className="text-[12px] text-pearl-400">
                  {data.mutualCount} mutual {data.mutualCount === 1 ? "friend" : "friends"}
                </span>
              </div>
            )}
          </div>

          {/* Stats — one line, the way every social profile reads. They were
              four boxed tiles (half the first screen on a phone), and the
              join date sat in one of them dressed up as a statistic. */}
          <div className="mt-4 flex flex-wrap items-baseline gap-x-5 gap-y-1">
            <Stat value={counts.followers} label="Followers" />
            <Stat value={counts.following} label="Following" />
            <Stat value={counts.friends} label="Friends" />
          </div>
          <div className="mt-2 inline-flex items-center gap-1.5 text-[12px] text-pearl-500">
            <Calendar size={12} className="shrink-0" />
            Joined {joined}
          </div>
        </div>
      </div>

      {/* ── Friends / Mutual friends ────────────────────────────────── */}
      {isSelf ? (
        <FriendsSection friends={data.friends} total={counts.friends} />
      ) : (
        me &&
        data.mutualFriends.length > 0 && (
          <MutualSection friends={data.mutualFriends} total={data.mutualCount} />
        )
      )}

      {/* ── Your Music ──────────────────────────────────────────────── */}
      <section>
        <SectionHeader title={isSelf ? "Your Music" : "Music"} />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <CountCard
            href={isSelf ? "/library/liked" : undefined}
            icon={<Heart size={18} />}
            tint="from-rose-500/25 to-pink-600/10 text-rose-300"
            value={counts.liked}
            label="Liked Songs"
            sub={(n) => `${n} ${n === 1 ? "song" : "songs"}`}
          />
          <CountCard
            href={isSelf ? "/library/playlists" : undefined}
            icon={<ListMusic size={18} />}
            tint="from-iris-500/25 to-violet-600/10 text-iris-300"
            value={counts.playlists}
            label="Playlists"
            sub={(n) => `${n} ${n === 1 ? "playlist" : "playlists"}`}
          />
          <CountCard
            href={isSelf ? "/library/artists" : undefined}
            icon={<Sparkles size={18} />}
            tint="from-fuchsia-500/25 to-purple-600/10 text-fuchsia-300"
            value={counts.artists}
            label="Followed Artists"
            sub={(n) => `${n} ${n === 1 ? "artist" : "artists"}`}
          />
          <CountCard
            href={isSelf ? "/library/liked" : undefined}
            icon={<Disc3 size={18} />}
            tint="from-amber-500/25 to-orange-600/10 text-amber-300"
            value={counts.albums}
            label="Albums"
            sub={(n) => `${n} in library`}
          />
        </div>
      </section>

      {/* ── Rooms & chats (was "Spaces", the last place that word was left) */}
      <section>
        <SectionHeader title={isSelf ? "Your rooms & chats" : "Rooms & cafés"} />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <CountCard
            href={isSelf ? "/library/rooms" : undefined}
            icon={<Headphones size={18} />}
            tint="from-emerald-500/25 to-teal-600/10 text-emerald-300"
            value={counts.joinedRooms}
            label="Joined Rooms"
            sub={(n) => `${n} ${n === 1 ? "room" : "rooms"}`}
          />
          <CountCard
            href="/cafes"
            icon={<Coffee size={18} />}
            tint="from-orange-500/25 to-red-600/10 text-orange-300"
            value={counts.cafes}
            label="Saved Cafés"
            sub={(n) => `${n} ${n === 1 ? "café" : "cafés"}`}
          />
          <CountCard
            href={isSelf ? "/rooms" : undefined}
            icon={<Sparkles size={18} />}
            tint="from-sky-500/25 to-blue-600/10 text-sky-300"
            value={counts.hosted}
            label="Hosted"
            sub={(n) => `${n} ${n === 1 ? "room" : "rooms"}`}
          />
          {isSelf ? (
            <CountCard
              href="/people"
              icon={<MessageCircle size={18} />}
              tint="from-violet-500/25 to-indigo-600/10 text-violet-300"
              value={counts.chats}
              label="Your Chats"
              sub={(n) => (n > 0 ? `${n} active` : "Start one")}
            />
          ) : (
            <CountCard
              icon={<ListMusic size={18} />}
              tint="from-violet-500/25 to-indigo-600/10 text-violet-300"
              value={publicPlaylists.length}
              label="Public Playlists"
              sub={(n) => `${n} shared`}
            />
          )}
        </div>
      </section>

      {/* ── Recent activity (owner only) ────────────────────────────── */}
      {isSelf && (
        <section>
          <SectionHeader title="Recent Activity" action={{ href: "/library/liked", label: "See all" }} />
          {data.recent.length === 0 ? (
            <EmptyCard>Play, like, and join rooms — your activity shows up here.</EmptyCard>
          ) : (
            <div className="card rounded-2xl divide-y divide-white/[0.05] overflow-hidden">
              {data.recent.map((a, i) => (
                <ActivityRow key={i} a={a} />
              ))}
            </div>
          )}
        </section>
      )}

      {/* ── Listening profile (owner only) ──────────────────────────── */}
      {isSelf && data.listening && (
        <section>
          <SectionHeader title="Your Listening Profile" />
          <div className="card rounded-2xl p-5">
            <p className="text-[13px] text-pearl-400">A view of your taste, from your likes.</p>
            <div className="mt-4 grid gap-5 lg:grid-cols-[minmax(0,320px)_1fr] items-start">
              <div className="flex items-center gap-4">
                <span
                  className="h-16 w-16 shrink-0 rounded-full grid place-items-center"
                  style={{
                    background: "conic-gradient(from 120deg, #7C5CFF, #EC4899, #A855F7, #7C5CFF)",
                  }}
                >
                  <span className="h-12 w-12 rounded-full bg-ink-950 grid place-items-center">
                    <Music2 size={20} className="text-iris-300" />
                  </span>
                </span>
                <div className="min-w-0">
                  <div className="text-[18px] font-display font-semibold text-pearl-50 leading-tight">
                    {data.listening.label}
                  </div>
                  <div className="text-[12.5px] text-pearl-400 mt-0.5">{data.listening.blurb}</div>
                </div>
              </div>

              {/* Genre bars */}
              <div>
                {data.listening.genres.length > 0 ? (
                  <div className="space-y-2">
                    {data.listening.genres.map((g) => (
                      <div key={g.name} className="flex items-center gap-3">
                        <span className="w-20 sm:w-24 shrink-0 text-[12px] text-pearl-300 truncate">
                          {g.name}
                        </span>
                        <span className="flex-1 h-2 rounded-full bg-white/[0.06] overflow-hidden">
                          <span
                            className="block h-full rounded-full"
                            style={{
                              width: `${Math.max(6, g.pct)}%`,
                              background: "linear-gradient(90deg, #7C5CFF, #EC4899)",
                            }}
                          />
                        </span>
                        <span className="w-9 text-right text-[11px] text-pearl-500 tabular-nums">
                          {g.pct}%
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[12.5px] text-pearl-500">
                    We&apos;ll break down your genres once your liked songs carry genre tags.
                  </p>
                )}
              </div>
            </div>

            <div className="mt-5 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <MiniStat value={data.listening.topArtist ?? "—"} label="Top artist" text />
              <MiniStat value={data.listening.likedTracks} label="Liked tracks" />
              <MiniStat value={data.listening.distinctArtists} label="Artists" />
              <MiniStat value={data.listening.distinctAlbums} label="Albums" />
            </div>
          </div>
        </section>
      )}

      {/* ── Public playlists ────────────────────────────────────────── */}
      {publicPlaylists.length > 0 && (
        <section>
          <SectionHeader
            title={isSelf ? "Your public playlists" : `Playlists by @${row.handle}`}
          />
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {publicPlaylists.map((p) => (
              <Link
                key={p.id}
                href={`/playlists/${p.id}`}
                className="group card rounded-2xl p-4 flex flex-col gap-3 hover:bg-white/[0.04] transition-colors"
              >
                <PlaylistCover
                  seed={p.coverSeed}
                  dataUrl={p.coverData}
                  name={p.name}
                  size={200}
                  rounded="rounded-xl"
                  className="!w-full !h-auto aspect-square"
                />
                <div className="min-w-0">
                  <div className="text-[14px] text-pearl-50 font-medium truncate">{p.name}</div>
                  <div className="text-[11.5px] text-pearl-400 mt-0.5">
                    {p.trackCount} {p.trackCount === 1 ? "song" : "songs"}
                  </div>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/* ═══════ Sections ══════════════════════════════════════════════════ */

function FriendsSection({ friends, total }: { friends: ProfileFriend[]; total: number }) {
  return (
    <section>
      <SectionHeader
        title="Friends"
        action={total > 0 ? { href: "/people", label: "See all" } : undefined}
      />
      <div className="-mx-3 sm:mx-0">
        <div className="px-3 sm:px-0 flex gap-3 overflow-x-auto no-scrollbar pb-1">
          {friends.map((f) => (
            <Link
              key={f.id}
              href={`/profile/${f.handle}`}
              className="w-[84px] shrink-0 text-center group"
            >
              <div className="relative mx-auto w-fit">
                <Avatar name={f.name} src={f.avatarData} size={64} className="!rounded-full" />
                {f.inRoom && (
                  <span
                    className="absolute -bottom-0.5 -right-0.5 h-4 w-4 rounded-full bg-mint-500 ring-2 ring-ink-950"
                    title="In a room"
                  />
                )}
              </div>
              <div className="mt-1.5 text-[12px] text-pearl-100 truncate">{f.name}</div>
              <div className="text-[10.5px] text-pearl-500 truncate">
                {f.inRoom ? "In a room" : `@${f.handle}`}
              </div>
            </Link>
          ))}

          {/* Find more people */}
          <Link
            href="/people"
            className="w-[84px] shrink-0 text-center group"
          >
            <div className="mx-auto h-16 w-16 rounded-full border border-dashed border-white/[0.14] bg-white/[0.02] grid place-items-center text-pearl-400 group-hover:border-iris-400/40 group-hover:text-iris-300 transition-colors">
              <Plus size={20} />
            </div>
            <div className="mt-1.5 text-[12px] text-pearl-200">Find</div>
            <div className="text-[10.5px] text-pearl-500">people</div>
          </Link>
        </div>
      </div>

      {total === 0 && (
        <EmptyCard>
          <span className="inline-flex items-center gap-2">
            <Users size={14} className="text-iris-300" />
            Follow people who follow you back and they&apos;ll show up here as friends.
          </span>
        </EmptyCard>
      )}
    </section>
  );
}

function MutualSection({ friends, total }: { friends: ProfileFriend[]; total: number }) {
  return (
    <section>
      <SectionHeader title={`${total} mutual ${total === 1 ? "friend" : "friends"}`} />
      <div className="-mx-3 sm:mx-0">
        <div className="px-3 sm:px-0 flex gap-3 overflow-x-auto no-scrollbar pb-1">
          {friends.map((f) => (
            <Link key={f.id} href={`/profile/${f.handle}`} className="w-[84px] shrink-0 text-center">
              <Avatar name={f.name} src={f.avatarData} size={64} className="!rounded-full mx-auto" />
              <div className="mt-1.5 text-[12px] text-pearl-100 truncate">{f.name}</div>
              <div className="text-[10.5px] text-pearl-500 truncate">@{f.handle}</div>
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}

function ActivityRow({ a }: { a: ProfileActivity }) {
  const icon =
    a.kind === "like" ? (
      <Heart size={15} className="text-rose-300" fill="currentColor" />
    ) : a.kind === "join" ? (
      <Headphones size={15} className="text-emerald-300" />
    ) : (
      <ListMusic size={15} className="text-iris-300" />
    );
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <span className="h-9 w-9 shrink-0 rounded-lg bg-white/[0.04] grid place-items-center overflow-hidden">
        {a.kind === "like" && a.artworkUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={a.artworkUrl} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" />
        ) : (
          icon
        )}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[13px] text-pearl-50 truncate">{a.title}</div>
        <div className="text-[11.5px] text-pearl-500 truncate">{a.subtitle}</div>
      </div>
      <span className="text-[11px] text-pearl-500 shrink-0">{timeAgo(a.at)}</span>
    </div>
  );
}

/* ═══════ Small pieces ══════════════════════════════════════════════ */

function SectionHeader({
  title,
  action,
}: {
  title: string;
  action?: { href: string; label: string };
}) {
  return (
    <div className="mb-3 flex items-end justify-between gap-4">
      <h2 className="font-display font-semibold tracking-tight text-fg-strong text-[19px] sm:text-[22px] leading-none">
        {title}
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
  );
}

function Stat({ value, label }: { value: number; label: string }) {
  return (
    <span className="inline-flex items-baseline gap-1.5">
      <span className="text-[16px] font-display font-semibold text-pearl-50 tabular-nums">
        {formatCount(value)}
      </span>
      <span className="text-[12.5px] text-pearl-400">{label}</span>
    </span>
  );
}

function CountCard({
  href,
  icon,
  tint,
  value,
  label,
  sub,
}: {
  href?: string;
  icon: React.ReactNode;
  tint: string;
  value: number;
  label: string;
  sub: (n: number) => string;
}) {
  const inner = (
    <>
      <span
        className={`h-11 w-11 shrink-0 rounded-xl grid place-items-center bg-gradient-to-br ${tint}`}
      >
        {icon}
      </span>
      <div className="mt-3">
        <div className="text-[14px] text-pearl-50 font-medium leading-tight">{label}</div>
        <div className="text-[11.5px] text-pearl-500 mt-0.5">{sub(value)}</div>
      </div>
    </>
  );
  const cls =
    "card rounded-2xl p-4 flex flex-col justify-between min-h-[112px] transition-colors";
  return href ? (
    <Link href={href} className={`${cls} hover:bg-white/[0.04]`}>
      {inner}
    </Link>
  ) : (
    <div className={cls}>{inner}</div>
  );
}

function MiniStat({
  value,
  label,
  text,
}: {
  value: string | number;
  label: string;
  text?: boolean;
}) {
  return (
    <div className="rounded-xl bg-white/[0.02] border border-white/[0.05] px-3.5 py-3">
      <div
        className={
          text
            ? "text-[14px] text-pearl-50 font-medium truncate"
            : "text-[18px] text-pearl-50 font-display font-semibold tabular-nums leading-none"
        }
      >
        {value}
      </div>
      <div className="mt-1 text-[11px] text-pearl-500">{label}</div>
    </div>
  );
}

function EmptyCard({ children }: { children: React.ReactNode }) {
  return (
    <div className="card rounded-2xl px-5 py-6 text-[12.5px] text-pearl-400">{children}</div>
  );
}

/* ═══════ Helpers ═══════════════════════════════════════════════════ */

function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(n);
}

function timeAgo(iso: string): string {
  const then = new Date(iso).getTime();
  const s = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d} d ago`;
  const w = Math.floor(d / 7);
  if (w < 5) return `${w} w ago`;
  const mo = Math.floor(d / 30);
  if (mo < 12) return `${mo} mo ago`;
  return `${Math.floor(d / 365)} y ago`;
}
