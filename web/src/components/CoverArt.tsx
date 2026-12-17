import { useEffect, useState } from "preact/hooks";
import { coverURL } from "../lib/api";
import { useCoverObjectURL } from "../lib/coverResources";
import type { CoverSize, Track } from "../types";

interface CoverArtProps {
  track: Track;
  size?: CoverSize;
  eager?: boolean;
  className?: string;
}

export function CoverArt({ track, size = "thumb", eager = false, className = "" }: CoverArtProps) {
  const [failed, setFailed] = useState(false);
  const sharedURL = useCoverObjectURL(size === "large" ? track : null, "large");
  const url = size === "large" ? sharedURL : track.hasCover ? coverURL(track, size) : "";

  useEffect(() => {
    setFailed(false);
  }, [url]);

  if (!track.hasCover || failed || !url) {
    return <CoverPlaceholder className={className} label={`${track.title} 的默认封面`} />;
  }

  return (
    <img
      className={`cover-art ${className}`}
      src={url}
      alt={`${track.title} 的封面`}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      crossOrigin="anonymous"
      draggable={false}
      tabIndex={-1}
      onError={() => setFailed(true)}
    />
  );
}

function CoverPlaceholder({ className, label }: { className: string; label: string }) {
  return (
    <span
      className={`cover-art cover-placeholder ${className}`}
      role="img"
      aria-label={label}
      tabIndex={-1}
    >
      <span className="cover-placeholder-disc" aria-hidden="true" />
    </span>
  );
}
