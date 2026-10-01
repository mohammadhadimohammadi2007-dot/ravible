import { cn } from "@/lib/utils";

export function Equalizer({ className, active = true }: { className?: string; active?: boolean }) {
  return (
    <div className={cn("flex items-end gap-[3px] h-3", className)}>
      {[...Array(5)].map((_, i) => (
        <span
          key={i}
          className="eq-bar"
          style={{
            animationPlayState: active ? "running" : "paused",
            opacity: active ? 1 : 0.4,
          }}
        />
      ))}
    </div>
  );
}
