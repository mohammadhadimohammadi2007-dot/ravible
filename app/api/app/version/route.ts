import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { APP_RELEASE } from "@/lib/app-release";

// Polled by the Android app's updater; must never be served stale by the CDN.
export const dynamic = "force-dynamic";

export function GET() {
  const r = APP_RELEASE;
  return NextResponse.json(
    {
      versionCode: r.versionCode,
      versionName: r.versionName,
      url: new URL(r.file, env.APP_URL).href,
      sha256: r.sha256,
      size: r.size,
      notes: r.notes,
      mandatory: r.mandatory,
      minVersionCode: r.minVersionCode,
      releasedAt: r.releasedAt,
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
