import Link from "next/link";
import { Logo } from "@/components/logo";
import { WaveRibbon } from "@/components/wave-ribbon";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative min-h-screen grid lg:grid-cols-2 overflow-hidden">
      {/* Left — form */}
      <div className="relative flex flex-col p-6 sm:p-10 lg:p-14">
        <Link href="/" className="inline-flex">
          <Logo size={60} />
        </Link>
        <div className="flex-1 grid place-items-center py-10">
          <div className="w-full max-w-md">{children}</div>
        </div>
        <p className="text-[11.5px] text-pearl-500 mt-4">
          © Ravible · Made for people who stay up too late listening.
        </p>
      </div>

      {/* Right — brand pane */}
      <aside className="relative hidden lg:flex items-center justify-center overflow-hidden border-l border-white/[0.05]">
        <div className="absolute inset-0 mesh-glow" />
        <div className="absolute inset-0 grain" />
        <div className="relative text-center px-10 max-w-lg">
          <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">
            Same room. Same second.
          </div>
          <h2
            className="mt-3 font-display font-semibold text-pearl-50 tracking-tight leading-[0.95] text-balance"
            style={{ fontSize: "clamp(38px, 4vw, 60px)" }}
          >
            Music you press play on together.
          </h2>
          <p className="mt-4 text-[14px] text-pearl-300 leading-relaxed">
            Public rooms, private rooms, and a little group chat that keeps up
            with the beat.
          </p>
          <div className="mt-8">
            <WaveRibbon seed="auth" bars={80} height={26} />
          </div>
        </div>
      </aside>
    </div>
  );
}
