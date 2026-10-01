import type { Metadata } from "next";
import { ListenClient } from "./listen-client";

/** Pull one string out of the (string | string[]) searchParams value. */
function one(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

/**
 * Open Graph tags so a pasted /listen link unfurls into a card — cover art,
 * "Title — Artist", a description — in Telegram, WhatsApp, iMessage and the
 * rest. This is what makes a shared song look like a shared song rather than a
 * bare URL. The image is the third-party artwork; the chat app's crawler
 * fetches it directly, so our CSP doesn't apply to it.
 */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const sp = await searchParams;
  const title = one(sp.t);
  const artist = one(sp.a);
  const img = one(sp.img);
  const name = title && artist ? `${title} — ${artist}` : "Listen on Ravible";
  const description = title ? `Listen to ${name} on Ravible.` : "Press play together on Ravible.";
  return {
    title: title || "Listen",
    description,
    openGraph: {
      title: name,
      description,
      type: "music.song",
      ...(img ? { images: [{ url: img }] } : {}),
    },
    twitter: {
      card: img ? "summary_large_image" : "summary",
      title: name,
      description,
      ...(img ? { images: [img] } : {}),
    },
  };
}

export default async function ListenPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  return (
    <ListenClient
      title={one(sp.t)}
      artist={one(sp.a)}
      album={one(sp.al)}
      durationSec={Number(one(sp.d)) || 0}
      artworkUrl={one(sp.img)}
      previewUrl={one(sp.p)}
    />
  );
}
