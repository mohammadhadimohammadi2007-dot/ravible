import { AppShell } from "@/components/layout/app-shell";
import { TickerProvider } from "@/components/ticker-provider";
import { AudioEngineLazy } from "@/components/audio-engine-lazy";
import { LikesHydrator } from "@/components/likes-hydrator";
import { SessionProvider } from "@/components/session-provider";

// No server-side session lookup here. Reading the session cookie in this
// layout made every page under it dynamic — /search, /radio, /rooms and the
// library pages lost their static prefetch, so each click waited on a full
// server round trip. The provider resolves the user in the browser instead;
// actions that need it wait for that (see `waitForSession`).
export default function AppGroupLayout({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider>
      <TickerProvider>
        <AppShell>{children}</AppShell>
        <AudioEngineLazy />
        <LikesHydrator />
      </TickerProvider>
    </SessionProvider>
  );
}
