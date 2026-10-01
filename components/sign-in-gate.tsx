"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/**
 * The one signed-out state for account-only pages (Chat, Library…). Each page
 * used to roll its own — Chat showed a card, Library bounced straight to
 * /sign-in, and the cards that did exist differed in size and copy. Both
 * buttons carry `next` so the visitor lands back here afterwards.
 */
export function SignInGate({
  icon: Icon,
  title,
  body,
}: {
  icon: React.ComponentType<{ size?: number; className?: string }>;
  title: string;
  body: string;
}) {
  const pathname = usePathname() || "/";
  const next = encodeURIComponent(pathname);
  return (
    <div className="flex items-center justify-center py-12 sm:py-16">
      <div className="card rounded-2xl p-8 sm:p-10 text-center max-w-md w-full">
        <div className="mx-auto h-14 w-14 rounded-2xl grid place-items-center bg-white/[0.04] border border-white/[0.06]">
          <Icon size={20} className="text-pearl-300" />
        </div>
        <h1 className="mt-4 text-[16px] text-pearl-50 font-medium">{title}</h1>
        <p className="mt-1.5 text-[13px] text-pearl-400 leading-relaxed">{body}</p>
        <div className="mt-5 flex items-center justify-center gap-2 flex-wrap">
          <Link href={`/sign-up?next=${next}`} className="btn btn-primary text-[12.5px]">
            Create free account
          </Link>
          <Link href={`/sign-in?next=${next}`} className="btn text-[12.5px]">
            Sign in
          </Link>
        </div>
      </div>
    </div>
  );
}
