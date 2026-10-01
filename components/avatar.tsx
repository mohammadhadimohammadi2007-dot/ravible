import { cn, gradientFromSeed, initials } from "@/lib/utils";

type Props = {
  name: string;
  /** Optional uploaded photo (base64 data URL). Falls back to the gradient. */
  src?: string | null;
  size?: number;
  ring?: "none" | "iris" | "mint";
  speaking?: boolean;
  className?: string;
};

export function Avatar({ name, src, size = 32, ring = "none", speaking = false, className }: Props) {
  const [a, b] = gradientFromSeed(name);
  const ringClass =
    ring === "iris"
      ? "ring-2 ring-iris-500/70 ring-offset-2 ring-offset-ink-950"
      : ring === "mint"
        ? "ring-2 ring-mint-500/70 ring-offset-2 ring-offset-ink-950"
        : "";
  return (
    <div className={cn("relative shrink-0", className)} style={{ width: size, height: size }}>
      {speaking && (
        <span
          className="absolute inset-0 rounded-full animate-pulse-ring"
          style={{ boxShadow: "0 0 0 2px rgba(74,222,128,0.6)" }}
        />
      )}
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt={name}
          className={cn("h-full w-full rounded-full object-cover", ringClass)}
        />
      ) : (
        <div
          className={cn(
            "flex h-full w-full items-center justify-center rounded-full font-medium text-white select-none",
            ringClass,
          )}
          style={{
            background: `linear-gradient(135deg, ${a} 0%, ${b} 100%)`,
            fontSize: size * 0.4,
            textShadow: "0 1px 2px rgba(0,0,0,0.3)",
          }}
        >
          {initials(name)}
        </div>
      )}
    </div>
  );
}
