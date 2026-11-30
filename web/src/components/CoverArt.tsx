import { useEffect, useMemo, useState } from "preact/hooks";
import { coverURL } from "../lib/api";
import type { CoverSize, Track } from "../types";

interface CoverArtProps {
  track: Track;
  size?: CoverSize;
  eager?: boolean;
  className?: string;
}

export function CoverArt({ track, size = "thumb", eager = false, className = "" }: CoverArtProps) {
  const [failed, setFailed] = useState(false);
  const url = coverURL(track, size);
  const initial = useMemo(() => {
    const value = Array.from(track.title.trim())[0] ?? "♪";
    return value.toUpperCase();
  }, [track.title]);

  useEffect(() => {
    setFailed(false);
  }, [url]);

  if (failed) {
    return (
      <span className={`cover-art cover-fallback ${className}`} role="img" aria-label={`${track.title} 的默认封面`}>
        <span>{initial}</span>
      </span>
    );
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
      onError={() => setFailed(true)}
    />
  );
}
