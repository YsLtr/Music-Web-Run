import type { CSSProperties } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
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
  const { currentTrack, isPlaying, currentTime, duration, buffering, retrying } = player;
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const canUseTransport = tracks.length > 0;
  const canSkip = tracks.length > 1;
  const displayTime = scrubTime ?? currentTime;
  const progress = duration > 0 ? Math.min(Math.max(displayTime / duration, 0), 1) : 0;
  const playLabel = retrying ? "取消重试" : buffering ? "暂停" : isPlaying ? "暂停" : "播放";
  const playbackLabel = retrying ? "RETRYING" : buffering ? "LOADING" : isPlaying ? "PLAYING" : "PAUSED";

  useEffect(() => {
    setScrubTime(null);
  }, [currentTrack?.id]);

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
          className={`transport-play ${isPlaying ? "is-playing" : ""} ${buffering ? "is-buffering" : ""}`}
          onClick={player.toggle}
          disabled={!canUseTransport}
          aria-label={playLabel}
          title={playLabel}
        >
          <span className="transport-play-ring" aria-hidden="true" />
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
            <span>{currentTrack ? formatTime(displayTime) : "0:00"}</span>
            <span>{currentTrack && duration > 0 ? formatTime(duration) : "--:--"}</span>
          </div>

          <RailProgress
            currentTime={displayTime}
            duration={duration}
            progress={progress}
            enabled={Boolean(currentTrack && duration > 0)}
            horizontal={compact}
            scrubbing={scrubTime !== null}
            onScrub={setScrubTime}
            onSeek={player.seek}
          />
        </div>
      </div>

      <div className="rail-now">
        {currentTrack ? (
          <>
            <span className="rail-now-kicker">{playbackLabel}</span>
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
  scrubbing: boolean;
  onScrub: (seconds: number | null) => void;
  onSeek: (seconds: number) => void;
}

function RailProgress({
  currentTime,
  duration,
  progress,
  enabled,
  horizontal,
  scrubbing,
  onScrub,
  onSeek,
}: RailProgressProps) {
  const scrubRef = useRef<number | null>(null);

  const timeAt = (element: HTMLElement, clientX: number, clientY: number): number | null => {
    if (!enabled || duration <= 0) {
      return null;
    }
    const bounds = element.getBoundingClientRect();
    const extent = horizontal ? bounds.width : bounds.height;
    if (extent <= 0) {
      return null;
    }
    const offset = horizontal ? clientX - bounds.left : clientY - bounds.top;
    const fraction = Math.min(Math.max(offset / extent, 0), 1);
    return fraction * duration;
  };

  const commitScrub = () => {
    const seconds = scrubRef.current;
    if (seconds === null) {
      return;
    }
    scrubRef.current = null;
    onScrub(null);
    onSeek(seconds);
  };

  return (
    <div
      className={`vertical-progress ${horizontal ? "is-horizontal" : ""} ${enabled ? "" : "is-disabled"} ${scrubbing ? "is-scrubbing" : ""}`}
      style={{ "--progress": progress } as CSSProperties}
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
        const seconds = timeAt(event.currentTarget, event.clientX, event.clientY);
        if (seconds === null) {
          return;
        }
        event.currentTarget.setPointerCapture(event.pointerId);
        scrubRef.current = seconds;
        onScrub(seconds);
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
          return;
        }
        const seconds = timeAt(event.currentTarget, event.clientX, event.clientY);
        if (seconds === null) {
          return;
        }
        scrubRef.current = seconds;
        onScrub(seconds);
      }}
      onPointerUp={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
          return;
        }
        event.currentTarget.releasePointerCapture(event.pointerId);
        commitScrub();
      }}
      onPointerCancel={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
          return;
        }
        event.currentTarget.releasePointerCapture(event.pointerId);
        scrubRef.current = null;
        onScrub(null);
      }}
      onLostPointerCapture={() => {
        commitScrub();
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
      <span className="progress-fill" aria-hidden="true" />
      <span className="progress-head-track" aria-hidden="true">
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
