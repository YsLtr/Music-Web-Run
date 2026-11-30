import type { Track, ViewMode } from "../types";
import { ArrowLeftIcon, LyricsIcon } from "./Icons";

interface TopBarProps {
  appName: string;
  count: number;
  currentTrack: Track | null;
  view: ViewMode;
  onToggleView: () => void;
}

export function TopBar({ appName, count, currentTrack, view, onToggleView }: TopBarProps) {
  const lyricsView = view === "lyrics";
  return (
    <header className="topbar">
      <div className="brand-lockup">
        <span className="brand-glyph" aria-hidden="true">
          <span />
        </span>
        <span className="brand-copy">
          <strong>{appName}</strong>
          <small>LOCAL ARCHIVE / 私人唱片</small>
        </span>
      </div>
      <div className="topbar-actions">
        <span className="library-count">
          <SparkDot />
          {count} {count === 1 ? "TRACK" : "TRACKS"}
        </span>
        <button
          type="button"
          className="view-switch"
          onClick={onToggleView}
          disabled={!currentTrack}
          aria-label={lyricsView ? "返回音乐列表" : "打开当前歌曲歌词"}
        >
          {lyricsView ? <ArrowLeftIcon /> : <LyricsIcon />}
          <span>{lyricsView ? "返回唱片库" : "歌词视图"}</span>
        </button>
      </div>
    </header>
  );
}

function SparkDot() {
  return <span className="spark-dot" aria-hidden="true" />;
}
