"use client";

import { useEffect, useState } from "react";
import {
  Calendar,
  CheckCircle2,
  Lock,
  Music2,
  Radio,
  Trophy,
  User as UserIcon,
  Wifi,
} from "lucide-react";
import Link from "next/link";
import { Avatar } from "@/components/avatar";
import { AvatarUploader } from "@/components/avatar-uploader";
import { BannerUploader } from "@/components/banner-uploader";
import { BadgeChip, BadgeRow } from "@/components/badge-chip";
import { visibleBadgesFor } from "@/lib/badges";
import { bannerGradient } from "@/lib/banners";
import { api, type ApiError } from "@/lib/api-client";
import { cn, gradientFromSeed } from "@/lib/utils";

type Me = {
  id: string;
  email: string;
  handle: string;
  name: string;
  emailVerified: boolean;
  avatarData: string | null;
  bannerData: string | null;
  bannerColor: string | null;
  preferredQuality: "low" | "high" | "auto";
  badges: string[];
  createdAt: string;
  roomsHosted: number;
};

type Tab = "profile" | "playback" | "achievements";

const QUALITY_OPTIONS = [
  {
    value: "high" as const,
    label: "High",
    detail: "~160 kbps",
    hint: "Best sound. Uses more data on cellular.",
    icon: Music2,
  },
  {
    value: "low" as const,
    label: "Data saver",
    detail: "~96 kbps",
    hint: "Half the data. Fine for phone speakers.",
    icon: Radio,
  },
  {
    value: "auto" as const,
    label: "Auto",
    detail: "WiFi = high, cellular = saver",
    hint: "Uses the browser's connection type when your device reports it.",
    icon: Wifi,
  },
];

export default function SettingsPage() {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("profile");

  useEffect(() => {
    (async () => {
      try {
        const res = await api<{ user: Me }>("/api/user/me");
        setMe(res.user);
      } catch (err) {
        const e = err as ApiError;
        setError(e.status === 401 ? "auth" : (e.detail ?? e.code));
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  if (loading) {
    return (
      <div className="card rounded-2xl p-14 text-center text-pearl-400 text-sm">
        Loading your settings…
      </div>
    );
  }
  if (error === "auth") {
    return (
      <div className="card rounded-2xl p-14 text-center">
        <div className="text-[16px] text-pearl-50 font-medium">Sign in to see your settings</div>
        <Link href="/sign-in?next=/settings" className="btn btn-primary text-[12.5px] mt-5 inline-flex">
          Sign in
        </Link>
      </div>
    );
  }
  if (!me) {
    return (
      <div className="card rounded-2xl p-14 text-center text-blush-400 text-sm">
        Couldn&apos;t load your profile. Try again in a moment.
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-8">
      <header className="space-y-1">
        <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">Settings</div>
        <h1 className="font-display font-semibold text-pearl-50 text-[36px] leading-tight tracking-tight">
          Your account
        </h1>
        <p className="text-[13px] text-pearl-400">
          Signed in as <span className="text-pearl-100">{me.handle}</span>
          {me.emailVerified ? null : (
            <span className="ml-2 text-[11px] text-amber-300">unverified — check your email</span>
          )}
        </p>
      </header>

      <div className="flex flex-wrap gap-1 border-b border-white/[0.06]">
        <TabButton active={tab === "profile"} onClick={() => setTab("profile")} icon={<UserIcon size={13} />}>
          Profile
        </TabButton>
        <TabButton active={tab === "playback"} onClick={() => setTab("playback")} icon={<Music2 size={13} />}>
          Playback
        </TabButton>
        <TabButton active={tab === "achievements"} onClick={() => setTab("achievements")} icon={<Trophy size={13} />}>
          Achievements
        </TabButton>
      </div>

      {tab === "profile" && <ProfileTab me={me} onChange={(u) => setMe({ ...me, ...u })} />}
      {tab === "playback" && <PlaybackTab me={me} onChange={(u) => setMe({ ...me, ...u })} />}
      {tab === "achievements" && <AchievementsTab me={me} />}
    </div>
  );
}

function TabButton({
  children,
  active,
  onClick,
  icon,
}: {
  children: React.ReactNode;
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-1.5 px-3 py-2 text-[13px] border-b-2 -mb-px transition-colors",
        active
          ? "border-iris-500 text-pearl-50"
          : "border-transparent text-pearl-400 hover:text-pearl-100",
      )}
    >
      {icon}
      {children}
    </button>
  );
}

function ProfileTab({ me, onChange }: { me: Me; onChange: (u: Partial<Me>) => void }) {
  const [name, setName] = useState(me.name);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function saveName(e: React.FormEvent) {
    e.preventDefault();
    if (name.trim() === me.name || saving) return;
    setSaving(true);
    setError(null);
    try {
      await api("/api/user/profile", {
        method: "PATCH",
        body: JSON.stringify({ name: name.trim() }),
      });
      onChange({ name: name.trim() });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      const e = err as ApiError;
      setError(e.detail ?? e.code);
    } finally {
      setSaving(false);
    }
  }

  const [c1, c2, c3] = gradientFromSeed(me.handle);
  const seededBanner = `linear-gradient(135deg, ${c1} 0%, ${c2} 55%, ${c3} 100%)`;
  const bannerBg = me.bannerData ? undefined : bannerGradient(me.bannerColor) ?? seededBanner;
  const joined = new Date(me.createdAt).toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
  });

  return (
    <div className="space-y-5">
      {/* Discord-style profile card: banner + big avatar overlay + name, handle,
          badges, and quick stats. Merges what used to live at /profile/[handle]
          into the settings surface so users have one place to manage themselves. */}
      <section className="relative overflow-hidden rounded-3xl card">
        <div
          className="relative h-[140px] sm:h-[180px] w-full"
          style={bannerBg ? { background: bannerBg } : undefined}
        >
          {me.bannerData && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={me.bannerData}
              alt=""
              aria-hidden
              className="absolute inset-0 h-full w-full object-cover"
            />
          )}
        </div>
        <div className="relative px-5 sm:px-8 pb-6">
          <div className="-mt-14 sm:-mt-16 flex items-end gap-3 flex-wrap">
            <div className="relative shrink-0 rounded-full ring-4 ring-ink-950">
              <Avatar
                name={me.name}
                src={me.avatarData}
                size={112}
                className="!rounded-full"
              />
            </div>
          </div>

          <div className="mt-4">
            <h2 className="font-display font-semibold text-pearl-50 text-[26px] sm:text-[30px] leading-tight tracking-tight">
              {me.name}
            </h2>
            <div className="mt-0.5 text-[13px] text-pearl-400">@{me.handle}</div>

            {me.badges.length > 0 && (
              <div className="mt-3">
                <BadgeRow slugs={me.badges} size="md" />
              </div>
            )}
          </div>

          <div className="mt-6 border-t border-white/[0.06] pt-4 grid sm:grid-cols-2 gap-3">
            <ProfileFact icon={<Calendar size={13} />} label="Joined">
              {joined}
            </ProfileFact>
            <ProfileFact icon={<Music2 size={13} />} label="Rooms hosted">
              {me.roomsHosted} {me.roomsHosted === 1 ? "room" : "rooms"}
            </ProfileFact>
          </div>
        </div>
      </section>

      <div className="flex justify-end">
        <Link
          href={`/profile/${me.handle}`}
          className="btn btn-ghost text-[12.5px]"
        >
          <UserIcon size={14} />
          View public profile
        </Link>
      </div>

      <section className="card rounded-2xl p-5">
        <AvatarUploader
          name={me.name}
          currentDataUrl={me.avatarData}
          onSaved={(data) => onChange({ avatarData: data })}
        />
      </section>

      <section className="card rounded-2xl p-5">
        <BannerUploader
          seed={me.handle}
          bannerData={me.bannerData}
          bannerColor={me.bannerColor}
          onSaved={(next) => onChange(next)}
        />
      </section>

      <section className="card rounded-2xl p-5">
        <form onSubmit={saveName} className="space-y-3">
          <div>
            <label className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-400">Display name</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              className="mt-1.5 w-full rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-2.5 text-[14px] text-pearl-50 outline-none focus:border-iris-500/40"
            />
          </div>
          <div className="text-[11.5px] text-pearl-500">
            ID <span className="text-pearl-100">@{me.handle}</span> is fixed for now.
          </div>
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={saving || name.trim() === me.name}
              className="btn btn-primary text-[12.5px] disabled:opacity-60"
            >
              {saving ? "Saving…" : "Save name"}
            </button>
            {saved && (
              <span className="inline-flex items-center gap-1 text-[11.5px] text-mint-400">
                <CheckCircle2 size={12} /> Saved
              </span>
            )}
            {error && <span className="text-[11.5px] text-blush-400">{error}</span>}
          </div>
        </form>
      </section>

      <TelegramSection />
    </div>
  );
}

function TelegramSection() {
  const [status, setStatus] = useState<{
    linked: boolean;
    botUsername: string | null;
    tgUsername?: string | null;
    tgFirstName?: string | null;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    try {
      const res = await api<typeof status & object>("/api/user/telegram");
      setStatus(res);
    } catch (err) {
      const e = err as ApiError;
      setError(e.detail ?? e.code);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  async function connect() {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ url: string | null; botUsername: string | null }>(
        "/api/user/telegram/link-token",
        { method: "POST", body: JSON.stringify({}) },
      );
      if (res.url) {
        // Open Telegram in a new tab so the user's site session survives.
        window.open(res.url, "_blank", "noopener,noreferrer");
      } else {
        setError("bot_not_configured");
      }
    } catch (err) {
      const e = err as ApiError;
      setError(e.detail ?? e.code);
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    if (!confirm("Disconnect your Telegram from Ravible?")) return;
    setBusy(true);
    setError(null);
    try {
      await api("/api/user/telegram", { method: "DELETE" });
      await refresh();
    } catch (err) {
      const e = err as ApiError;
      setError(e.detail ?? e.code);
    } finally {
      setBusy(false);
    }
  }

  if (loading) return null;

  return (
    <section className="card rounded-3xl p-6 sm:p-8">
      <div className="flex items-start gap-4 flex-wrap">
        <div className="min-w-0 flex-1">
          <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">
            Telegram
          </div>
          <h2 className="mt-1 font-display font-semibold text-[22px] text-pearl-50 tracking-tight">
            AudioAX bot
          </h2>
          <p className="mt-2 text-[13px] text-pearl-300 max-w-2xl">
            Connect your Telegram so you can drop audio files into{" "}
            {status?.botUsername ? (
              <span className="text-pearl-100">@{status.botUsername}</span>
            ) : (
              <span className="text-pearl-100">the AudioAX bot</span>
            )}{" "}
            and add them straight to your Liked or a playlist. Uploads stay
            private to you.
          </p>

          {status?.linked ? (
            <div className="mt-4 rounded-xl bg-white/[0.03] border border-white/[0.06] px-4 py-3 inline-flex items-center gap-3">
              <CheckCircle2 size={14} className="text-mint-400" />
              <div className="text-[12.5px] text-pearl-100">
                Connected as{" "}
                <span className="text-pearl-50 font-medium">
                  {status.tgUsername ? `@${status.tgUsername}` : status.tgFirstName ?? "your Telegram"}
                </span>
              </div>
            </div>
          ) : (
            <p className="mt-3 text-[12px] text-pearl-500">
              You&apos;ll get redirected to Telegram. Press <span className="text-pearl-200">Start</span> and you&apos;re linked.
            </p>
          )}
        </div>

        <div className="flex items-center gap-2">
          {status?.linked ? (
            <button
              onClick={disconnect}
              disabled={busy}
              className="btn btn-ghost text-[12.5px] text-blush-300 hover:text-blush-200"
            >
              {busy ? "…" : "Disconnect"}
            </button>
          ) : (
            <button
              onClick={connect}
              disabled={busy}
              className="btn btn-primary text-[12.5px]"
            >
              {busy ? "Opening Telegram…" : "Connect Telegram"}
            </button>
          )}
        </div>
      </div>

      {error && <div className="mt-3 text-[11.5px] text-blush-400">{error}</div>}
    </section>
  );
}

function ProfileFact({
  icon,
  label,
  children,
}: {
  icon: React.ReactNode;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-xl bg-white/[0.02] border border-white/[0.05] px-4 py-3">
      <div className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-500 inline-flex items-center gap-1.5">
        {icon}
        {label}
      </div>
      <div className="mt-1 text-[13.5px] text-pearl-100">{children}</div>
    </div>
  );
}

function PlaybackTab({ me, onChange }: { me: Me; onChange: (u: Partial<Me>) => void }) {
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function pick(value: Me["preferredQuality"]) {
    if (value === me.preferredQuality || saving) return;
    setSaving(value);
    setError(null);
    try {
      await api("/api/user/preferences", {
        method: "PATCH",
        body: JSON.stringify({ preferredQuality: value }),
      });
      onChange({ preferredQuality: value });
    } catch (err) {
      const e = err as ApiError;
      setError(e.detail ?? e.code);
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="space-y-5">
      <section className="card rounded-2xl p-5">
        <div>
          <h2 className="text-[14px] text-pearl-50 font-medium">Streaming quality</h2>
          <p className="text-[12px] text-pearl-400 mt-1">
            Applied on the next track you play. Cached tracks at the old quality keep
            playing until you clear them.
          </p>
        </div>
        <div className="mt-4 grid gap-2">
          {QUALITY_OPTIONS.map((opt) => {
            const active = me.preferredQuality === opt.value;
            const Icon = opt.icon;
            return (
              <button
                key={opt.value}
                onClick={() => pick(opt.value)}
                disabled={!!saving}
                className={cn(
                  "text-left rounded-xl border p-3.5 transition-colors flex items-start gap-3",
                  active
                    ? "border-iris-500/40 bg-iris-500/[0.06]"
                    : "border-white/[0.06] hover:border-white/[0.12]",
                )}
              >
                <span
                  className={cn(
                    "h-9 w-9 grid place-items-center rounded-lg shrink-0",
                    active ? "bg-iris-500/15 text-iris-300" : "bg-white/[0.04] text-pearl-300",
                  )}
                >
                  <Icon size={16} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="text-[13.5px] text-pearl-50">{opt.label}</span>
                    <span className="text-[10.5px] font-mono text-pearl-500">{opt.detail}</span>
                    {active && (
                      <CheckCircle2 size={13} className="text-iris-300 ml-auto" />
                    )}
                  </span>
                  <span className="block text-[12px] text-pearl-400 mt-0.5">{opt.hint}</span>
                </span>
              </button>
            );
          })}
        </div>
        {error && (
          <div className="mt-3 text-[11.5px] text-blush-400">{error}</div>
        )}
      </section>
    </div>
  );
}

function AchievementsTab({ me }: { me: Me }) {
  const owned = new Set(me.badges);
  const visible = visibleBadgesFor(me.badges);
  return (
    <div className="space-y-5">
      <section className="card rounded-2xl p-5">
        <h2 className="text-[14px] text-pearl-50 font-medium">Badges</h2>
        <p className="text-[12px] text-pearl-400 mt-1">
          {me.badges.length === 0
            ? "You haven't earned any badges yet."
            : `You've earned ${me.badges.length} badge${me.badges.length === 1 ? "" : "s"}.`}
        </p>
        <div className="mt-4 grid sm:grid-cols-2 gap-3">
          {visible.map((def) => {
            const has = owned.has(def.slug);
            return (
              <div
                key={def.slug}
                className={cn(
                  "rounded-xl border p-3.5 transition-opacity",
                  has ? "border-white/[0.12]" : "border-white/[0.05] opacity-50",
                )}
              >
                <div className="flex items-center gap-2">
                  <BadgeChip slug={def.slug} size="md" />
                  {has ? (
                    <CheckCircle2 size={12} className="text-mint-400 ml-auto" />
                  ) : (
                    <Lock size={11} className="text-pearl-500 ml-auto" />
                  )}
                </div>
                <div className="mt-2 text-[12px] text-pearl-400">{def.blurb}</div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
