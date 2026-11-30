import { formatTime } from "../lib/format";
import type { Player } from "../hooks/usePlayer";
import type { Track } from "../types";
import { NextIcon, PauseIcon, PlayIcon, PreviousIcon } from "./Icons";

interface TransportRailProps {
  player: Player;
  tracks: Track[];
}

export function TransportRail({ player, tracks }: TransportRailProps) {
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

      <div className="rail-clock" aria-hidden="true">
        <span>{currentTrack ? formatTime(currentTime) : "0:00"}</span>
        <span>{currentTrack && duration > 0 ? formatTime(duration) : "--:--"}</span>
      </div>

      <VerticalProgress
        currentTime={currentTime}
        duration={duration}
        progress={progress}
        enabled={Boolean(currentTrack && duration > 0)}
        onSeek={player.seek}
      />

      <div className="rail-now">
        {currentTrack ? (
          <>
            <span className="rail-now-kicker">{isPlaying ? "NOW PLAYING" : "PAUSED"}</span>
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

interface VerticalProgressProps {
  currentTime: number;
  duration: number;
  progress: number;
  enabled: boolean;
  onSeek: (seconds: number) => void;
}

function VerticalProgress({ currentTime, duration, progress, enabled, onSeek }: VerticalProgressProps) {
  const seekAt = (element: HTMLElement, clientY: number) => {
    if (!enabled || duration <= 0) {
      return;
    }
    const bounds = element.getBoundingClientRect();
    if (bounds.height <= 0) {
      return;
    }
    const fraction = Math.min(Math.max((clientY - bounds.top) / bounds.height, 0), 1);
    onSeek(fraction * duration);
  };

  return (
    <div
      className={`vertical-progress ${enabled ? "" : "is-disabled"}`}
      role="slider"
      tabIndex={enabled ? 0 : -1}
      aria-label="播放进度"
      aria-orientation="vertical"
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
        seekAt(event.currentTarget, event.clientY);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          seekAt(event.currentTarget, event.clientY);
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
        if (event.key === "ArrowDown" || event.key === "ArrowRight") {
          event.preventDefault();
          onSeek(currentTime + 5);
        } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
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
      <span className="progress-fill" style={{ height: `${progress * 100}%` }} aria-hidden="true">
        <span className="progress-head" />
      </span>
      <span className="progress-ticks" aria-hidden="true">
        {Array.from({ length: 9 }, (_, index) => (
          <i key={index} />
        ))}
      </span>
    </div>
  );
}
