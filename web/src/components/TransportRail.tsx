import { formatTime } from "../lib/format";
import type { Player } from "../hooks/usePlayer";
import type { Track, ViewMode } from "../types";
import { CoverArt } from "./CoverArt";
import { MusicNoteIcon, NextIcon, PauseIcon, PlayIcon, PreviousIcon } from "./Icons";

interface TransportRailProps {
  player: Player;
  tracks: Track[];
  view: ViewMode;
  compact: boolean;
  onToggleView: () => void;
}

export function TransportRail({
  player,
  tracks,
  view,
  compact,
  onToggleView,
}: TransportRailProps) {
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
        <button
          type="button"
          className={`rail-vinyl ${isPlaying ? "is-playing" : ""} ${view === "lyrics" ? "is-lyrics" : ""}`}
          onClick={onToggleView}
          disabled={!currentTrack}
          aria-label={view === "lyrics" ? "关闭歌词，返回唱片库" : "打开歌词视图"}
          title={view === "lyrics" ? "返回唱片库" : "查看歌词"}
        >
          {currentTrack ? (
            <span className="rail-vinyl-record vinyl-record">
              <span className="vinyl-picture">
                <CoverArt track={currentTrack} size="thumb" eager className="vinyl-cover" />
              </span>
              <span className="vinyl-grooves" aria-hidden="true" />
              <span className="vinyl-sheen" aria-hidden="true" />
              <span className="vinyl-hole" aria-hidden="true" />
            </span>
          ) : (
            <span className="rail-vinyl-record is-empty" aria-hidden="true">
              <MusicNoteIcon size={16} />
            </span>
          )}
        </button>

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
        style={horizontal ? { width: `${progress * 100}%` } : { height: `${progress * 100}%` }}
        aria-hidden="true"
      >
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
