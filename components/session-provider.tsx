"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";

export type SessionUser = {
  id: string;
  email: string;
  handle: string;
  name: string;
  emailVerified: boolean;
  mfaEnabled: boolean;
  avatarData: string | null;
  bannerData: string | null;
  bannerColor: string | null;
  preferredQuality: "low" | "high" | "auto";
  badges: string[];
};

type Ctx = {
  user: SessionUser | null;
  loading: boolean;
  refresh: () => Promise<void>;
  /**
   * Resolves with the user once the session lookup has finished. For actions
   * gated on sign-in: `user` is still null while the lookup is in flight, so
   * a signed-in listener who tapped play in that first moment used to be
   * bounced to /sign-in as if they were a guest.
   */
  waitForSession: () => Promise<SessionUser | null>;
};

const SessionContext = createContext<Ctx>({
  user: null,
  loading: true,
  refresh: async () => {},
  waitForSession: async () => null,
});

export function useSession() {
  return useContext(SessionContext);
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);
  const pending = useRef<Promise<SessionUser | null> | null>(null);
  const latest = useRef<SessionUser | null>(null);

  async function load(): Promise<SessionUser | null> {
    try {
      const res = await fetch("/api/auth/session", { credentials: "same-origin" });
      const body = await res.json();
      const u = (body.user ?? null) as SessionUser | null;
      latest.current = u;
      setUser(u);
      return u;
    } catch {
      latest.current = null;
      setUser(null);
      return null;
    } finally {
      setLoading(false);
    }
  }

  async function refresh() {
    pending.current = load();
    await pending.current;
  }

  const waitForSession = () => pending.current ?? Promise.resolve(latest.current);

  useEffect(() => {
    refresh();
  }, []);

  return (
    <SessionContext.Provider value={{ user, loading, refresh, waitForSession }}>
      {children}
    </SessionContext.Provider>
  );
}
