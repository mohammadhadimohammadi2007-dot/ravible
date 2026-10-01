"use client";

import dynamic from "next/dynamic";

/**
 * Client-side wrapper that lazy-loads the real AudioEngine. Split out from
 * the app-group layout because `next/dynamic({ ssr: false })` isn't allowed
 * in a server component. The AudioEngine is a hidden `<audio>` element
 * plus effects — users don't see it before they hit play, so deferring its
 * ~30 KB chunk shaves that off the initial bundle on slow ISP paths.
 */
export const AudioEngineLazy = dynamic(
  () => import("@/components/audio-engine").then((m) => ({ default: m.AudioEngine })),
  { ssr: false },
);
