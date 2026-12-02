import type { CSSProperties } from "preact";
import { formatTime } from "../lib/format";
import type { Player } from "../hooks/usePlayer";
import type { Track } from "../types";
import { NextIcon, PauseIcon, PlayIcon, PreviousIcon } from "./Icons";

interface TransportRailProps {
  player: Player;
  tracks: Track[];
  compact: boolean;
}

export function TransportRail({ player, tracks, compact }: TransportRailProps) {
  const { currentTrack, isPlaying, currentTime, duration, buffering } = player;
  const canUseTransport = tracks.length > 0;
  const canSkip = tracks.length > 1;
  const progress = duration > 0 ? Math.min(Math.max(currentTime / duration, 0), 1) : 0;

  return (
    <aside className="transport-rail" aria-label="播放控制">
      <div className="rail-controls">
        <button
          type="button"
          className="transport-skip"
          onClick={player.previous}
          disabled={!canSkip}
          aria-label="上一首"
          title="上一首"
        >
          <PreviousIcon />
        </button>
        <button
          type="button"
          className={`transport-play ${buffering ? "is-buffering" : ""}`}
          onClick={player.toggle}
          disabled={!canUseTransport}
          aria-label={isPlaying ? "暂停" : "播放"}
          title={isPlaying ? "暂停" : "播放"}
        >
          {buffering ? <span className="mini-spinner" aria-hidden="true" /> : isPlaying ? <PauseIcon /> : <PlayIcon />}
        </button>
        <button
          type="button"
          className="transport-skip"
          onClick={player.next}
          disabled={!canSkip}
          aria-label="下一首"
          title="下一首"
        >
          <NextIcon />
        </button>
      </div>

      <div className="rail-scrub">
        <span className="rail-vinyl-slot" aria-hidden="true" />

        <div className="rail-scrub-main">
          <div className="rail-clock" aria-hidden="true">
            <span>{currentTrack ? formatTime(currentTime) : "0:00"}</span>
            <span>{currentTrack && duration > 0 ? formatTime(duration) : "--:--"}</span>
          </div>

          <RailProgress
            currentTime={currentTime}
            duration={duration}
            progress={progress}
            enabled={Boolean(currentTrack && duration > 0)}
            horizontal={compact}
            onSeek={player.seek}
          />
        </div>
      </div>

      <div className="rail-now">
        {currentTrack ? (
          <>
            <span className="rail-now-kicker">{isPlaying ? "PLAYING" : "PAUSED"}</span>
            <strong title={currentTrack.title}>{currentTrack.title}</strong>
            <span title={currentTrack.artist || "未知艺术家"}>{currentTrack.artist || "未知艺术家"}</span>
          </>
        ) : (
          <>
            <span className="rail-now-kicker">STANDBY</span>
            <span>选择一张唱片</span>
          </>
        )}
      </div>

      <span className="rail-index" aria-hidden="true">
        {currentTrack ? `${String(player.currentIndex + 1).padStart(2, "0")} / ${String(tracks.length).padStart(2, "0")}` : "00 / 00"}
      </span>
    </aside>
  );
}

interface RailProgressProps {
  currentTime: number;
  duration: number;
  progress: number;
  enabled: boolean;
  horizontal: boolean;
  onSeek: (seconds: number) => void;
}

function RailProgress({
  currentTime,
  duration,
  progress,
  enabled,
  horizontal,
  onSeek,
}: RailProgressProps) {
  const seekAt = (element: HTMLElement, clientX: number, clientY: number) => {
    if (!enabled || duration <= 0) {
      return;
    }
    const bounds = element.getBoundingClientRect();
    const extent = horizontal ? bounds.width : bounds.height;
    if (extent <= 0) {
      return;
    }
    const offset = horizontal ? clientX - bounds.left : clientY - bounds.top;
    const fraction = Math.min(Math.max(offset / extent, 0), 1);
    onSeek(fraction * duration);
  };

  return (
    <div
      className={`vertical-progress ${horizontal ? "is-horizontal" : ""} ${enabled ? "" : "is-disabled"}`}
      role="slider"
      tabIndex={enabled ? 0 : -1}
      aria-label="播放进度"
      aria-orientation={horizontal ? "horizontal" : "vertical"}
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(currentTime)}
      aria-valuetext={`${formatTime(currentTime)} / ${formatTime(duration)}`}
      aria-disabled={!enabled}
      onPointerDown={(event) => {
        if (!enabled || event.button !== 0) {
          return;
        }
        event.currentTarget.setPointerCapture(event.pointerId);
        seekAt(event.currentTarget, event.clientX, event.clientY);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          seekAt(event.currentTarget, event.clientX, event.clientY);
        }
      }}
      onPointerUp={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      }}
      onPointerCancel={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      }}
      onKeyDown={(event) => {
        if (!enabled) {
          return;
        }
        if (event.key === "ArrowRight" || (!horizontal && event.key === "ArrowDown")) {
          event.preventDefault();
          onSeek(currentTime + 5);
        } else if (event.key === "ArrowLeft" || (!horizontal && event.key === "ArrowUp")) {
          event.preventDefault();
          onSeek(currentTime - 5);
        } else if (event.key === "Home") {
          event.preventDefault();
          onSeek(0);
        } else if (event.key === "End") {
          event.preventDefault();
          onSeek(duration);
        }
      }}
    >
      <span className="progress-spine" aria-hidden="true" />
      <span
        className="progress-fill"
        style={{ "--progress-value": `${progress * 100}%` } as CSSProperties}
        aria-hidden="true"
      >
        <span className="progress-head" />
      </span>
      <span className="progress-ticks" aria-hidden="true">
        {Array.from({ length: 9 }, (_, index) => (
          <i key={index} style={{ "--tick": index } as CSSProperties} />
        ))}
      </span>
    </div>
  );
}
