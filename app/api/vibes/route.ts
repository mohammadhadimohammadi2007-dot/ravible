import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp, err, json } from "@/lib/http";

/**
 * List all public vibes for the browse rail on /search and (eventually)
 * a dedicated /vibes page. Rows are ordered by their editorial `position`
 * so the seed script controls the order.
 */

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const ip = clientIp(req);
  const rl = await rateLimit(`vibes:${ip}`, rateLimits.search.max * 2, rateLimits.search.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  try {
    const rows = await db.execute<{
      slug: string;
      title: string;
      subtitle: string;
      icon: string;
      gradient: string;
      language: string | null;
      genre_like: string | null;
      image_url: string | null;
    }>(sql`
      SELECT slug, title, subtitle, icon, gradient, language, genre_like, image_url
      FROM ${tables.vibes}
      WHERE visibility = 'public'
      ORDER BY position, slug
    `);
    const res = json({
      vibes: rows.map((r) => ({
        slug: r.slug,
        title: r.title,
        subtitle: r.subtitle,
        icon: r.icon,
        gradient: r.gradient,
        language: r.language,
        genre_like: r.genre_like,
        imageUrl: r.image_url,
      })),
    });
    res.headers.set("Cache-Control", "public, max-age=300, s-maxage=600, stale-while-revalidate=3600");
    return res;
  } catch (e) {
    console.warn("[/api/vibes] list failed:", (e as Error).message);
    return json({ vibes: [] });
  }
}
