import { useEffect, useRef } from "preact/hooks";
import type { Track, ViewMode } from "../types";
import { CoverArt } from "./CoverArt";

interface VinylPlayerProps {
  track: Track | null;
  isPlaying: boolean;
  view: ViewMode;
  compact: boolean;
  onToggleView: () => void;
  onLocateCurrent: () => void;
}

const LONG_PRESS_MS = 480;
const LONG_PRESS_TOLERANCE = 10;

export function VinylPlayer({
  track,
  isPlaying,
  view,
  compact,
  onToggleView,
  onLocateCurrent,
}: VinylPlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressPointRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const longPressFiredRef = useRef(false);

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressPointRef.current = null;
  };

  useEffect(() => clearLongPress, []);

  useEffect(() => {
    const container = containerRef.current;
    const app = container?.closest(".app-shell") as HTMLElement | null;
    const progress = document.querySelector<HTMLElement>(".vertical-progress");
    const rail = document.querySelector<HTMLElement>(".transport-rail");
    const slot = document.querySelector<HTMLElement>(".rail-vinyl-slot");
    const main = document.querySelector<HTMLElement>(".main-stage");
    if (!container || !app || !progress || !rail || !slot || !main) {
      return;
    }

    const updateGeometry = () => {
      const appBounds = app.getBoundingClientRect();
      const progressBounds = progress.getBoundingClientRect();
      const railBounds = rail.getBoundingClientRect();
      const slotBounds = slot.getBoundingClientRect();
      const mainBounds = main.getBoundingClientRect();
      const size = compact
        ? Math.min(mainBounds.width * 0.58, mainBounds.height * 0.42, 320)
        : Math.min((progressBounds.height * 2) / 3, mainBounds.width * 0.56);
      const revealRatio = compact ? 1 : Math.min(0.4, Math.max(0.18, mainBounds.width / 3000));
      const visible = compact ? 0 : size * revealRatio;
      app.style.setProperty("--vinyl-size", `${size}px`);
      app.style.setProperty("--vinyl-visible", `${visible}px`);
      app.style.setProperty("--vinyl-clearance", `${visible}px`);
      app.style.setProperty("--vinyl-center-y", `${progressBounds.top + progressBounds.height / 2 - appBounds.top}px`);
      app.style.setProperty("--vinyl-rail-edge", `${railBounds.right - appBounds.left}px`);
      app.style.setProperty("--vinyl-mini-x", `${slotBounds.left + slotBounds.width / 2 - appBounds.left}px`);
      app.style.setProperty("--vinyl-mini-y", `${slotBounds.top + slotBounds.height / 2 - appBounds.top}px`);
      app.style.setProperty("--vinyl-stage-center-x", `${mainBounds.left + mainBounds.width / 2 - appBounds.left}px`);
      app.style.setProperty("--vinyl-stage-center-y", `${mainBounds.top + mainBounds.height / 2 - appBounds.top}px`);
    };

    updateGeometry();
    const frame = window.requestAnimationFrame(updateGeometry);
    const observer = new ResizeObserver(updateGeometry);
    observer.observe(progress);
    observer.observe(rail);
    observer.observe(slot);
    observer.observe(main);
    window.addEventListener("resize", updateGeometry);
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", updateGeometry);
      for (const property of [
        "--vinyl-size",
        "--vinyl-visible",
        "--vinyl-clearance",
        "--vinyl-center-y",
        "--vinyl-rail-edge",
        "--vinyl-mini-x",
        "--vinyl-mini-y",
        "--vinyl-stage-center-x",
        "--vinyl-stage-center-y",
      ]) {
        app.style.removeProperty(property);
      }
    };
  }, [compact]);

  const handlePointerDown = (event: PointerEvent) => {
    if (view !== "library" || (event.pointerType === "mouse" && event.button !== 0)) {
      return;
    }
    clearLongPress();
    longPressFiredRef.current = false;
    longPressPointRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
    };
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      if (!longPressPointRef.current) {
        return;
      }
      longPressFiredRef.current = true;
      onLocateCurrent();
    }, LONG_PRESS_MS);
  };

  const handlePointerMove = (event: PointerEvent) => {
    const point = longPressPointRef.current;
    if (!point || point.pointerId !== event.pointerId) {
      return;
    }
    if (Math.hypot(event.clientX - point.x, event.clientY - point.y) > LONG_PRESS_TOLERANCE) {
      clearLongPress();
    }
  };

  const handlePointerEnd = (event: PointerEvent) => {
    const point = longPressPointRef.current;
    if (point && point.pointerId !== event.pointerId) {
      return;
    }
    clearLongPress();
  };

  if (!track) {
    return null;
  }

  return (
    <div className="vinyl-float" ref={containerRef}>
      <button
        type="button"
        className={`vinyl-button ${isPlaying ? "is-playing" : ""} ${view === "lyrics" ? "is-lyrics" : ""}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onPointerLeave={clearLongPress}
        onContextMenu={(event) => {
          if (longPressPointRef.current || longPressFiredRef.current) {
            event.preventDefault();
          }
        }}
        onClick={(event) => {
          if (longPressFiredRef.current) {
            longPressFiredRef.current = false;
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          onToggleView();
        }}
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
      </button>
    </div>
  );
}
