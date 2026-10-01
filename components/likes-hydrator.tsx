"use client";

import { useEffect } from "react";
import { useSession } from "@/components/session-provider";
import { usePlayer } from "@/lib/store";

/**
 * On sign-in (user goes from null → set) pull the authoritative liked-songs
 * list from Postgres and replace whatever localStorage was carrying. Runs
 * silently — a guest keeps their local-only likes.
 */
export function LikesHydrator() {
  const { user } = useSession();
  const hydrate = usePlayer((s) => s.hydrateLikesFromServer);

  useEffect(() => {
    if (user?.id) hydrate();
  }, [user?.id, hydrate]);

  return null;
}
