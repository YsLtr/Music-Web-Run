import type { CSSProperties } from "preact";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Cava } from "./components/Cava";
import { LibraryView } from "./components/LibraryView";
import { LyricsView } from "./components/LyricsView";
import { TransportRail } from "./components/TransportRail";
import { VinylPlayer } from "./components/VinylPlayer";
import { useLibrary } from "./hooks/useLibrary";
import { useMediaQuery } from "./hooks/useMediaQuery";
import { usePlayer } from "./hooks/usePlayer";
import { useTheme } from "./hooks/useTheme";
import { coverURL } from "./lib/api";
import { themeVariables } from "./lib/colors";
import { applyThemeIcon } from "./lib/favicon";
import type { ViewMode } from "./types";

const PLAYLIST_STORAGE_KEY = "mwr.playlist.v1";

function loadPlaylist(): string[] {
  try {
    const stored = window.localStorage.getItem(PLAYLIST_STORAGE_KEY);
    if (!stored) {
      return [];
    }
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return [...new Set(parsed.filter((id): id is string => typeof id === "string"))];
  } catch {
    return [];
  }
}

function savePlaylist(playlist: string[]) {
  try {
    window.localStorage.setItem(PLAYLIST_STORAGE_KEY, JSON.stringify(playlist));
  } catch {}
}

function loadAnalysisEnabled(): boolean {
  try {
    const value = new URLSearchParams(window.location.search).get("cava");
    return value !== "0" && value !== "off";
  } catch {
    return true;
  }
}

export function App() {
  const { library, loading, error: libraryError, reload } = useLibrary();
  const tracks = library?.tracks ?? [];
  const appName = library?.app ?? "音乐网页跑";
  const [playlist, setPlaylist] = useState<string[]>(loadPlaylist);
  const [analysisEnabled] = useState(loadAnalysisEnabled);
  const playlistIndices = useMemo(() => {
    const indexById = new Map(tracks.map((track, index) => [track.id, index]));
    return playlist.flatMap((id) => {
      const index = indexById.get(id);
      return index === undefined ? [] : [index];
    });
  }, [playlist, tracks]);
  const player = usePlayer(tracks, appName, playlistIndices, analysisEnabled);
  const [view, setView] = useState<ViewMode>("library");
  const portraitMobile = useMediaQuery("(max-width: 760px) and (orientation: portrait)");
  const adjacentTracks = useMemo(() => {
    const index = player.currentIndex;
    if (index < 0) {
      return { previous: null, next: null };
    }
    const queue = playlistIndices.includes(index)
      ? playlistIndices
      : tracks.map((_, trackIndex) => trackIndex);
    const position = queue.indexOf(index);
    return {
      previous: position > 0 ? tracks[queue[position - 1]] ?? null : null,
      next:
        position >= 0 && position < queue.length - 1
          ? tracks[queue[position + 1]] ?? null
          : null,
    };
  }, [player.currentIndex, playlistIndices, tracks]);
  const theme = useTheme(player.currentTrack);
  const previousTheme = useTheme(adjacentTracks.previous);
  const nextTheme = useTheme(adjacentTracks.next);
  const currentTimeRef = useRef(0);
  currentTimeRef.current = player.currentTime;
  const hasCurrent = Boolean(player.currentTrack);
  const showLyrics = view === "lyrics" && Boolean(player.currentTrack);
  const instrumentalStage = showLyrics && !player.currentTrack?.hasLyrics;
  const backdropURL = player.currentTrack?.hasCover ? coverURL(player.currentTrack, "large") : "";

  useEffect(() => {
    applyThemeIcon(theme);
  }, [theme]);

  useEffect(() => {
    savePlaylist(playlist);
  }, [playlist]);

  const toggleView = () => {
    if (!player.currentTrack) {
      return;
    }
    setView((current) => (current === "library" ? "lyrics" : "library"));
  };

  const addToPlaylist = useCallback((trackId: string) => {
    setPlaylist((current) => [...current.filter((id) => id !== trackId), trackId]);
  }, []);

  const removeFromPlaylist = useCallback((trackId: string) => {
    setPlaylist((current) => current.filter((id) => id !== trackId));
  }, []);

  const playPlaylist = useCallback(() => {
    if (playlistIndices.length === 0) {
      return;
    }
    player.playTrack(playlistIndices[0], true);
  }, [player.playTrack, playlistIndices]);

  const selectTrack = useCallback((index: number) => {
    if (index === player.currentIndex) {
      player.toggle();
      return;
    }
    player.playTrack(index, true);
  }, [player.currentIndex, player.playTrack, player.toggle]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target?.isContentEditable ||
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT"
      ) {
        return;
      }

      const key = event.key.toLowerCase();
      if (event.code === "Space" || key === "k") {
        event.preventDefault();
        player.toggle();
      } else if (key === "arrowright") {
        if (player.currentTrack) {
          event.preventDefault();
          player.seek(currentTimeRef.current + 5);
        }
      } else if (key === "arrowleft") {
        if (player.currentTrack) {
          event.preventDefault();
          player.seek(currentTimeRef.current - 5);
        }
      } else if (key === "n") {
        player.next();
      } else if (key === "p") {
        player.previous();
      } else if (key === "l") {
        if (hasCurrent) {
          toggleView();
        }
      } else if (key === "escape") {
        setView("library");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasCurrent, player.currentTrack, player.next, player.previous, player.seek, player.toggle]);

  const themeStyle = {
    ...themeVariables(theme),
    "--progress-start": previousTheme.accentHex,
    "--progress-end": nextTheme.accentHex,
  } as unknown as CSSProperties;

  const libraryElement = useMemo(
    () => (
      <LibraryView
        tracks={tracks}
        totalBytes={library?.totalBytes ?? 0}
        currentIndex={player.currentIndex}
        isPlaying={player.isPlaying}
        loading={loading}
        error={libraryError}
        playlist={playlist}
        onSelect={selectTrack}
        onPlayPlaylist={playPlaylist}
        onAddToPlaylist={addToPlaylist}
        onRemoveFromPlaylist={removeFromPlaylist}
        onReload={reload}
      />
    ),
    [
      tracks,
      library?.totalBytes,
      player.currentIndex,
      player.isPlaying,
      playlist,
      loading,
      libraryError,
      playPlaylist,
      addToPlaylist,
      removeFromPlaylist,
      reload,
    ],
  );

  return (
    <div
      className={`app-shell ${showLyrics ? "is-lyrics-mode" : ""} ${player.currentTrack ? "has-vinyl" : ""} ${instrumentalStage ? "is-instrumental-stage" : ""} ${portraitMobile ? "is-portrait-mobile" : ""}`}
      style={themeStyle}
      data-audio-graph={player.audioGraph}
    >
      <div
        className={`app-atmosphere ${backdropURL ? "has-cover" : ""}`}
        style={backdropURL ? { backgroundImage: `url("${backdropURL}")` } : undefined}
        aria-hidden="true"
      />
      <div className="app-veil" aria-hidden="true" />
      <Cava
        analyser={player.analyser}
        playing={player.isPlaying}
        orbital={instrumentalStage}
      />
      <TransportRail
        player={player}
        tracks={tracks}
        compact={portraitMobile}
      />
      {player.currentTrack ? (
        <VinylPlayer
          track={player.currentTrack}
          isPlaying={player.isPlaying}
          view={view}
          compact={portraitMobile}
          onToggleView={toggleView}
        />
      ) : null}
      <main className="main-stage">
        <div
          className={`library-stage ${showLyrics ? "" : "is-active"}`}
          aria-hidden={showLyrics}
          inert={showLyrics}
        >
          {libraryElement}
        </div>
        {showLyrics ? (
          <LyricsView
            key={player.currentTrack.id}
            track={player.currentTrack}
            currentTime={player.currentTime}
            duration={player.duration}
            isPlaying={player.isPlaying}
            getCurrentTime={player.getCurrentTime}
            onSeek={player.seek}
          />
        ) : null}
      </main>

      <div className="sr-only" aria-live="polite">
        {player.currentTrack
          ? `${player.isPlaying ? "正在播放" : "已暂停"} ${player.currentTrack.title}`
          : "尚未选择歌曲"}
      </div>

      {player.error ? (
        <div className="error-toast" role="alert">
          <span>{player.error}</span>
          <button type="button" onClick={player.clearError} aria-label="关闭错误提示">
            ×
          </button>
        </div>
      ) : null}
    </div>
  );
}
