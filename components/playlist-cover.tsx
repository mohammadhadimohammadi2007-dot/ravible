import { CoverArt } from "@/components/cover-art";
import { cn } from "@/lib/utils";

type Props = {
  seed: string;
  name?: string;
  size?: number;
  className?: string;
  rounded?: string;
  dataUrl?: string | null;
};

/**
 * Playlist artwork. If a base64 `dataUrl` has been uploaded (or fetched from
 * an import source), render that. Otherwise fall back to the deterministic
 * gradient tile via CoverArt so an unstyled playlist still looks intentional.
 */
export function PlaylistCover({
  seed,
  name,
  size = 96,
  className,
  rounded = "rounded-xl",
  dataUrl,
}: Props) {
  if (dataUrl) {
    return (
      <div
        className={cn("relative overflow-hidden shrink-0 bg-white/[0.03]", rounded, className)}
        style={{ width: size, height: size }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={dataUrl}
          alt={name ?? seed}
          width={size}
          height={size}
          loading="lazy"
          className="h-full w-full object-cover"
        />
        <div className="absolute inset-0 pointer-events-none ring-1 ring-inset ring-white/[0.06]" />
      </div>
    );
  }
  return <CoverArt seed={seed} title={name} size={size} className={className} rounded={rounded} />;
}
