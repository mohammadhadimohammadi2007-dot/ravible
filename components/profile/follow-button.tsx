"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, UserMinus, UserPlus } from "lucide-react";
import { api, type ApiError } from "@/lib/api-client";
import { cn } from "@/lib/utils";

/**
 * Follow / unfollow control on a visitor's view of someone's profile. The
 * initial state is computed server-side (the page knows whether the viewer
 * already follows this handle); this component just flips it and calls the
 * follow API, then refreshes the route so the follower count re-renders.
 */
export function FollowButton({
  handle,
  initialFollowing,
  className,
}: {
  handle: string;
  initialFollowing: boolean;
  className?: string;
}) {
  const router = useRouter();
  const [following, setFollowing] = useState(initialFollowing);
  const [busy, setBusy] = useState(false);
  const [hover, setHover] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    if (busy) return;
    const next = !following;
    setFollowing(next);
    setBusy(true);
    setError(null);
    try {
      await api(`/api/people/${encodeURIComponent(handle)}/follow`, {
        method: next ? "POST" : "DELETE",
      });
      router.refresh();
    } catch (e) {
      setFollowing(!next); // revert
      const err = e as ApiError;
      setError(err.detail ?? err.code);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        onClick={toggle}
        disabled={busy}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        className={cn(
          "inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[13px] font-medium transition-colors disabled:opacity-60",
          following
            ? "border border-white/[0.12] text-pearl-100 hover:border-blush-500/40 hover:text-blush-200"
            : "bg-iris-500 hover:bg-iris-600 text-white",
          className,
        )}
      >
        {following ? (
          hover ? (
            <>
              <UserMinus size={14} /> Unfollow
            </>
          ) : (
            <>
              <Check size={14} /> Following
            </>
          )
        ) : (
          <>
            <UserPlus size={14} /> Follow
          </>
        )}
      </button>
      {error && <span className="text-[11px] text-blush-400">{error}</span>}
    </div>
  );
}
