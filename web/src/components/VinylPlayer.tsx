import { useEffect, useRef, useState } from "preact/hooks";
import type { Track, ViewMode } from "../types";
import { CoverArt } from "./CoverArt";

interface VinylPlayerProps {
  track: Track | null;
  isPlaying: boolean;
  view: ViewMode;
  onToggleView: () => void;
  onHoverChange: (open: boolean) => void;
}

export function VinylPlayer({ track, isPlaying, view, onToggleView, onHoverChange }: VinylPlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    onHoverChange(open);
  }, [onHoverChange, open]);

  useEffect(() => {
    return () => onHoverChange(false);
  }, [onHoverChange]);

  useEffect(() => {
    const container = containerRef.current;
    const app = container?.closest(".app-shell") as HTMLElement | null;
    const progress = document.querySelector<HTMLElement>(".vertical-progress");
    const rail = document.querySelector<HTMLElement>(".transport-rail");
    const main = document.querySelector<HTMLElement>(".main-stage");
    if (!container || !app || !progress || !rail || !main) {
      return;
    }

    const updateGeometry = () => {
      const appBounds = app.getBoundingClientRect();
      const progressBounds = progress.getBoundingClientRect();
      const railBounds = rail.getBoundingClientRect();
      const mainBounds = main.getBoundingClientRect();
      const size = Math.min((progressBounds.height * 2) / 3, mainBounds.width * 0.56);
      app.style.setProperty("--vinyl-size", `${size}px`);
      app.style.setProperty("--vinyl-peek", `${size / 7}px`);
      app.style.setProperty("--vinyl-open", `${size * 0.4}px`);
      app.style.setProperty("--vinyl-center-y", `${progressBounds.top + progressBounds.height / 2 - appBounds.top}px`);
      app.style.setProperty("--vinyl-rail-edge", `${railBounds.right - appBounds.left}px`);
    };

    updateGeometry();
    const frame = window.requestAnimationFrame(updateGeometry);
    const observer = new ResizeObserver(updateGeometry);
    observer.observe(progress);
    observer.observe(rail);
    window.addEventListener("resize", updateGeometry);
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", updateGeometry);
      for (const property of ["--vinyl-size", "--vinyl-peek", "--vinyl-open", "--vinyl-center-y", "--vinyl-rail-edge"]) {
        app.style.removeProperty(property);
      }
    };
  }, []);

  if (!track) {
    return null;
  }

  return (
    <div className="vinyl-float" ref={containerRef}>
      <button
        type="button"
        className={`vinyl-button ${isPlaying ? "is-playing" : ""} ${view === "lyrics" ? "is-lyrics" : ""}`}
        onClick={onToggleView}
        onPointerEnter={() => setOpen(true)}
        onPointerLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        aria-label={view === "lyrics" ? "关闭歌词，返回唱片库" : "打开歌词视图"}
        title={view === "lyrics" ? "返回唱片库" : "查看歌词"}
      >
        <span className="vinyl-shadow" aria-hidden="true" />
        <span className="vinyl-record">
          <span className="vinyl-picture">
            <CoverArt track={track} size="large" eager className="vinyl-cover" />
          </span>
          <span className="vinyl-grooves" aria-hidden="true" />
          <span className="vinyl-sheen" aria-hidden="true" />
          <span className="vinyl-hole" aria-hidden="true" />
        </span>
        <span className="vinyl-edge-label" aria-hidden="true">
          {view === "lyrics" ? "BACK" : "LYRICS"}
        </span>
      </button>
    </div>
  );
}
