import type { Metadata } from "next";

/**
 * The artist's name comes straight from the slug rather than from a fetch.
 *
 * Metadata is produced on the server before the page's own client-side load,
 * so fetching the profile here would double every artist request — and the
 * slug already carries the name well enough for a tab label ("dariush-eghbali"
 * → "Dariush Eghbali"). The page corrects it once real data arrives.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const name = decodeURIComponent(slug)
    .split("-")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
  return {
    title: name || "Artist",
    description: `${name || "This artist"} on Ravible — top tracks, releases and more.`,
  };
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
