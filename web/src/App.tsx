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
import { themeVariables } from "./lib/colors";
import { useCoverObjectURL } from "./lib/coverResources";
import { applyThemeIcon } from "./lib/favicon";
import { consumeSharedTrackId } from "./lib/share";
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

function isEditableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT")
  );
}

export function App() {
  const { library, loading, error: libraryError, reload } = useLibrary();
  const tracks = library?.tracks ?? [];
  const appName = library?.app ?? "音乐网页跑";
  const [playlist, setPlaylist] = useState<string[]>(loadPlaylist);
  const [analysisEnabled] = useState(loadAnalysisEnabled);
  const [locateRequest, setLocateRequest] = useState(0);
  const playlistIndices = useMemo(() => {
    const indexById = new Map(tracks.map((track, index) => [track.id, index]));
    return playlist.flatMap((id) => {
      const index = indexById.get(id);
      return index === undefined ? [] : [index];
    });
  }, [playlist, tracks]);
  const player = usePlayer(tracks, appName, playlistIndices, analysisEnabled);
  const [view, setView] = useState<ViewMode>("library");
  const sharedTrackHandledRef = useRef(false);
  const portraitMobile = useMediaQuery("(max-width: 760px) and (orientation: portrait)");
  const theme = useTheme(player.currentTrack);
  const previousTheme = useTheme(player.previousTrack);
  const currentTimeRef = useRef(0);
  currentTimeRef.current = player.currentTime;
  const hasCurrent = Boolean(player.currentTrack);
  const showLyrics = view === "lyrics" && Boolean(player.currentTrack);
  const instrumentalStage = showLyrics && !player.currentTrack?.hasLyrics;
  const backdropURL = useCoverObjectURL(player.currentTrack, "large");

  useEffect(() => {
    applyThemeIcon(theme);
  }, [theme]);

  useEffect(() => {
    savePlaylist(playlist);
  }, [playlist]);

  useEffect(() => {
    if (sharedTrackHandledRef.current || loading) {
      return;
    }
    sharedTrackHandledRef.current = true;
    const sharedTrackId = consumeSharedTrackId();
    if (!sharedTrackId) {
      return;
    }
    const sharedIndex = tracks.findIndex((track) => track.id === sharedTrackId);
    if (sharedIndex < 0) {
      return;
    }
    setView("lyrics");
    player.playTrack(sharedIndex, true);
  }, [loading, tracks, player.playTrack]);

  const toggleView = useCallback(() => {
    if (!hasCurrent) {
      return;
    }
    setView((current) => (current === "library" ? "lyrics" : "library"));
  }, [hasCurrent]);

  const locateCurrentTrack = useCallback(() => {
    if (view !== "library") {
      return;
    }
    setLocateRequest((current) => current + 1);
  }, [view]);

  const addToPlaylist = useCallback((trackId: string) => {
    setPlaylist((current) => [...current.filter((id) => id !== trackId), trackId]);
  }, []);

  const removeFromPlaylist = useCallback((trackId: string) => {
    setPlaylist((current) => current.filter((id) => id !== trackId));
  }, []);

  const reorderPlaylist = useCallback((next: string[]) => {
    setPlaylist(next);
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
      if (event.defaultPrevented) {
        return;
      }
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (isEditableTarget(target)) {
        return;
      }

      const code = event.code;
      if (code === "Space") {
        event.preventDefault();
        if (!event.repeat) {
          player.toggle();
        }
        return;
      }
      if (event.repeat && code !== "ArrowLeft" && code !== "ArrowRight") {
        return;
      }
      if (code === "KeyK") {
        event.preventDefault();
        player.toggle();
      } else if (code === "ArrowRight") {
        if (target?.closest('[role="slider"]')) {
          return;
        }
        if (player.currentTrack) {
          event.preventDefault();
          player.seek(currentTimeRef.current + 5);
        }
      } else if (code === "ArrowLeft") {
        if (target?.closest('[role="slider"]')) {
          return;
        }
        if (player.currentTrack) {
          event.preventDefault();
          player.seek(currentTimeRef.current - 5);
        }
      } else if (code === "KeyN") {
        player.next();
      } else if (code === "KeyP") {
        player.previous();
      } else if (code === "KeyL") {
        if (hasCurrent) {
          toggleView();
        }
      } else if (code === "Escape") {
        if (player.error) {
          event.preventDefault();
          player.clearError();
        } else if (view === "lyrics") {
          event.preventDefault();
          setView("library");
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    hasCurrent,
    player.clearError,
    player.currentTrack,
    player.error,
    player.next,
    player.previous,
    player.seek,
    player.toggle,
    toggleView,
    view,
  ]);

  useEffect(() => {
    let pointerDownTarget: EventTarget | null = null;

    const onPointerDown = (event: PointerEvent) => {
      pointerDownTarget = event.target;
    };

    const releasePointerFocus = () => {
      const target = pointerDownTarget;
      pointerDownTarget = null;
      if (!target || isEditableTarget(target)) {
        return;
      }
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        active !== document.body &&
        active.contains(target instanceof Node ? target : null) &&
        !isEditableTarget(active)
      ) {
        active.blur();
      }
    };

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", releasePointerFocus, true);
    window.addEventListener("pointercancel", releasePointerFocus, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", releasePointerFocus, true);
      window.removeEventListener("pointercancel", releasePointerFocus, true);
    };
  }, []);

  const themeStyle = {
    ...themeVariables(theme),
    "--progress-start": previousTheme.accentHex,
    "--progress-end": theme.accentHex,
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
        onReorderPlaylist={reorderPlaylist}
        onReload={reload}
        locateRequest={locateRequest}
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
      reorderPlaylist,
      reload,
      locateRequest,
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
        portraitMobile={portraitMobile}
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
          onLocateCurrent={locateCurrentTrack}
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
        {showLyrics && player.currentTrack ? (
          <LyricsView
            key={player.currentTrack.id}
            track={player.currentTrack}
            currentTime={player.currentTime}
            duration={player.duration}
            isPlaying={player.isPlaying}
            buffering={player.buffering}
            retrying={player.retrying}
            getCurrentTime={player.getCurrentTime}
            onSeek={player.seek}
          />
        ) : null}
      </main>

      <div className="sr-only" aria-live="polite">
        {player.currentTrack
          ? `${player.retrying ? "正在重试" : player.buffering ? "正在加载" : player.isPlaying ? "正在播放" : "已暂停"} ${player.currentTrack.title}`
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
