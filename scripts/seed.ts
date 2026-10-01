/**
 * Seed the DB with a demo user + a handful of public tracks and rooms so
 * the app has something to render on a fresh install.
 *
 * Run: `npm run db:seed`
 *
 * PRODUCTION SAFETY
 * -----------------
 * This script refuses to run when NODE_ENV=production. The demo account has a
 * known handle and, previously, a password hard-coded in source — a seeded
 * production database therefore shipped with a publicly-known credential.
 *
 * The password is no longer in this file. It comes from SEED_DEMO_PASSWORD, or
 * is generated randomly and printed once. Either way there is nothing in the
 * repository that unlocks an account.
 */
import "dotenv/config";
import { randomBytes } from "node:crypto";
import { db, tables } from "../lib/db";
import { hashPassword } from "../lib/auth/password";
import { eq } from "drizzle-orm";

if (process.env.NODE_ENV === "production" && process.env.ALLOW_PRODUCTION_SEED !== "yes") {
  console.error(
    "Refusing to seed a production database.\n" +
      "Demo accounts do not belong in production. If you are certain, set " +
      "ALLOW_PRODUCTION_SEED=yes and supply SEED_DEMO_PASSWORD.",
  );
  process.exit(1);
}

// Random by default, so a forgotten seed run doesn't leave a guessable
// account behind. Override with SEED_DEMO_PASSWORD when you need to log in.
const generatedPassword = randomBytes(18).toString("base64url");

const DEMO_USER = {
  email: process.env.SEED_DEMO_EMAIL ?? "ada@ravible.local",
  handle: "ada.lovelace",
  name: "Ada Lovelace",
  password: process.env.SEED_DEMO_PASSWORD ?? generatedPassword,
};

const TRACKS = [
  { id: "seed:s1", title: "Midnight Vessel", artist: "Halcyon", album: "Late Room", durationMs: 214000, genre: "Electronic" },
  { id: "seed:s2", title: "Paper Cathedrals", artist: "Neon Choir", album: "Weightless", durationMs: 197000, genre: "Indie" },
  { id: "seed:s3", title: "Silver on Glass", artist: "Rue Ivy", album: "Long Amber", durationMs: 243000, genre: "Alt-Pop" },
  { id: "seed:s4", title: "Salt & Static", artist: "Ocean Field", album: "Blueprint", durationMs: 258000, genre: "Ambient" },
  { id: "seed:s5", title: "Coastline Blur", artist: "Astral Drift", album: "Overtones", durationMs: 189000, genre: "Chillhop" },
  { id: "seed:s6", title: "Two Rooms Away", artist: "Lantern Kids", album: "Warm Ceiling", durationMs: 221000, genre: "Indie" },
  { id: "seed:s7", title: "Backlit Rain", artist: "Vellichor", album: "Cerulean", durationMs: 265000, genre: "Electronic" },
  { id: "seed:s8", title: "Kite String", artist: "Rue Ivy", album: "Long Amber", durationMs: 202000, genre: "Alt-Pop" },
  { id: "seed:s9", title: "Slow Traffic", artist: "Cassette Sun", album: "Held Breath", durationMs: 231000, genre: "R&B" },
  { id: "seed:s10", title: "The Long Way Home", artist: "Marlowe", album: "Departures", durationMs: 274000, genre: "Folk" },
];

const ROOMS = [
  { slug: "late-room-3am", name: "Late Room 3AM", description: "Slow electronic for the last shift.", genre: "Electronic", nowPlaying: "seed:s1" },
  { slug: "indie-reading-room", name: "Indie Reading Room", description: "Quiet corners and quiet chords.", genre: "Indie", nowPlaying: "seed:s6" },
  { slug: "golden-hour", name: "Golden Hour", description: "Sunset alt-pop, one repeat play.", genre: "Alt-Pop", nowPlaying: "seed:s8" },
  { slug: "ambient-study", name: "Ambient Study", description: "Long forms, low lights.", genre: "Ambient", nowPlaying: "seed:s4" },
];

async function main() {
  console.log("Seeding…");

  const existing = await db.query.users.findFirst({
    where: eq(tables.users.email, DEMO_USER.email),
    columns: { id: true },
  });
  let userId: string;
  if (existing) {
    console.log("• Demo user already exists, reusing");
    userId = existing.id;
  } else {
    const passwordHash = await hashPassword(DEMO_USER.password);
    const [user] = await db
      .insert(tables.users)
      .values({
        email: DEMO_USER.email,
        handle: DEMO_USER.handle,
        name: DEMO_USER.name,
        passwordHash,
        emailVerifiedAt: new Date(),
        avatarSeed: DEMO_USER.handle,
      })
      .returning({ id: tables.users.id });
    userId = user.id;
    // Printed once, to the operator's terminal only — never persisted.
    console.log(`• Created demo user (email: ${DEMO_USER.email})`);
    if (!process.env.SEED_DEMO_PASSWORD) {
      console.log(`  Generated password (shown once): ${DEMO_USER.password}`);
    }
  }

  for (const t of TRACKS) {
    await db
      .insert(tables.tracks)
      .values({
        id: t.id,
        title: t.title,
        artist: t.artist,
        album: t.album,
        durationMs: t.durationMs,
        genre: t.genre,
        source: "seed",
      })
      .onConflictDoNothing();
  }
  console.log(`• Upserted ${TRACKS.length} tracks`);

  for (const r of ROOMS) {
    const [existing] = await db.select({ id: tables.rooms.id }).from(tables.rooms).where(eq(tables.rooms.slug, r.slug)).limit(1);
    if (existing) continue;
    const [room] = await db
      .insert(tables.rooms)
      .values({
        slug: r.slug,
        name: r.name,
        description: r.description,
        genre: r.genre,
        visibility: "public",
        coverSeed: r.name,
        nowPlayingTrackId: r.nowPlaying,
        ownerId: userId,
        isPlaying: true,
        playbackStartedAt: new Date(),
      })
      .returning();
    await db.insert(tables.roomMembers).values({
      roomId: room.id,
      userId,
      role: "host",
    });
  }
  console.log(`• Upserted ${ROOMS.length} rooms`);

  console.log("Done.");
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
