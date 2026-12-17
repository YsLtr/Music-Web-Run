import type { CSSProperties } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { formatBytes } from "../lib/format";
import type { Track } from "../types";
import { CoverArt } from "./CoverArt";
import {
  ArrowSwitchDownIcon,
  ArrowSwitchIcon,
  ArrowSwitchUpIcon,
  ChevronRightIcon,
  DragHandleIcon,
  MusicNoteIcon,
  PlayIcon,
  SearchIcon,
} from "./Icons";

const SWIPE_COMMIT = 54;
const SWIPE_LIMIT = 108;
const SWIPE_RESIST = 34;

type LibraryMode = "library" | "playlist";

interface LibraryViewProps {
  tracks: Track[];
  totalBytes: number;
  currentIndex: number;
  isPlaying: boolean;
  loading: boolean;
  error: string | null;
  playlist: string[];
  onSelect: (index: number) => void;
  onPlayPlaylist: () => void;
  onAddToPlaylist: (trackId: string) => void;
  onRemoveFromPlaylist: (trackId: string) => void;
  onReorderPlaylist: (playlist: string[]) => void;
  onReload: () => void;
  locateRequest: number;
}

interface PlaylistEntry {
  track: Track;
  index: number;
  playlistIndex: number;
  position: number;
}

interface DisplayRow {
  track: Track;
  index: number;
  playlistIndex: number;
  playlistPosition: number;
}

interface ReorderState {
  fromDisplay: number;
  targetDisplay: number;
  startTop: number;
  deltaY: number;
  rowHeight: number;
}

interface ReorderItem {
  playlistIndex: number;
  center: number;
}

interface ReorderSession {
  pointerId: number;
  startY: number;
  fromDisplay: number;
  fromPlaylistIndex: number;
  targetDisplay: number;
  startTop: number;
  rowHeight: number;
  scrollEl: HTMLElement;
  items: ReorderItem[];
}

interface PreviewItem {
  kind: "row" | "placeholder";
  rowIndex: number;
}

function trackMatches(track: Track, needle: string): boolean {
  if (!needle) {
    return true;
  }
  const haystack = [track.title, track.artist, track.album, track.format]
    .filter(Boolean)
    .join(" ")
    .toLocaleLowerCase();
  return haystack.includes(needle);
}

function directRowShells(list: HTMLElement): HTMLElement[] {
  return Array.from(list.children).filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && child.classList.contains("track-shell"),
  );
}

export function LibraryView({
  tracks,
  totalBytes,
  currentIndex,
  isPlaying,
  loading,
  error,
  playlist,
  onSelect,
  onPlayPlaylist,
  onAddToPlaylist,
  onRemoveFromPlaylist,
  onReorderPlaylist,
  onReload,
  locateRequest,
}: LibraryViewProps) {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<LibraryMode>("library");
  const [reorder, setReorder] = useState<ReorderState | null>(null);
  const [switchBurst, setSwitchBurst] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const reorderRef = useRef<ReorderSession | null>(null);
  const cleanupRef = useRef<() => void>(() => undefined);
  const pendingFlipRef = useRef<Map<string, number> | null>(null);
  const flipAnimationsRef = useRef(new Map<HTMLElement, Animation>());
  const locateHandledRef = useRef(locateRequest);
  const pendingLocateIdRef = useRef<string | null>(null);
  const locateScrollFrameRef = useRef<number | null>(null);
  const locateRingAnimationsRef = useRef<Animation[]>([]);
  const switchBurstTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current();
      flipAnimationsRef.current.forEach((animation) => animation.cancel());
      flipAnimationsRef.current.clear();
    };
  }, []);

  const cancelFlipAnimations = () => {
    flipAnimationsRef.current.forEach((animation) => animation.cancel());
    flipAnimationsRef.current.clear();
  };

  const captureRowTops = (): Map<string, number> | null => {
    const list = listRef.current;
    if (!list) {
      return null;
    }
    const tops = new Map<string, number>();
    for (const shell of directRowShells(list)) {
      const id = shell.dataset.trackId;
      if (id) {
        tops.set(id, shell.getBoundingClientRect().top);
      }
    }
    return tops;
  };

  useLayoutEffect(() => {
    const previous = pendingFlipRef.current;
    if (!previous) {
      return;
    }
    pendingFlipRef.current = null;
    const list = listRef.current;
    if (!list || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    for (const shell of directRowShells(list)) {
      const id = shell.dataset.trackId;
      const oldTop = id ? previous.get(id) : undefined;
      if (oldTop === undefined) {
        continue;
      }
      const delta = oldTop - shell.getBoundingClientRect().top;
      if (Math.abs(delta) < 1) {
        continue;
      }
      const animation = shell.animate(
        [{ transform: `translateY(${delta}px)` }, { transform: "translateY(0)" }],
        { duration: 160, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
      );
      flipAnimationsRef.current.set(shell, animation);
      animation.finished
        .catch(() => undefined)
        .finally(() => {
          if (flipAnimationsRef.current.get(shell) === animation) {
            flipAnimationsRef.current.delete(shell);
          }
        });
    }
  }, [reorder?.targetDisplay]);

  const indexById = useMemo(() => {
    return new Map(tracks.map((track, index) => [track.id, index]));
  }, [tracks]);

  const playlistEntries = useMemo(() => {
    const entries: PlaylistEntry[] = [];
    playlist.forEach((id, playlistIndex) => {
      const index = indexById.get(id);
      const track = index === undefined ? undefined : tracks[index];
      if (index === undefined || !track) {
        return;
      }
      entries.push({
        track,
        index,
        playlistIndex,
        position: entries.length + 1,
      });
    });
    return entries;
  }, [indexById, playlist, tracks]);

  const playlistById = useMemo(() => {
    return new Map(playlistEntries.map((entry) => [entry.track.id, entry]));
  }, [playlistEntries]);

  const filteredLibrary = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return tracks
      .map((track, index) => ({ track, index }))
      .filter(({ track }) => trackMatches(track, needle));
  }, [query, tracks]);

  const filteredPlaylist = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return playlistEntries.filter(({ track }) => trackMatches(track, needle));
  }, [playlistEntries, query]);

  const rows = useMemo<DisplayRow[]>(() => {
    if (mode === "playlist") {
      return filteredPlaylist.map((entry) => ({
        track: entry.track,
        index: entry.index,
        playlistIndex: entry.playlistIndex,
        playlistPosition: entry.position,
      }));
    }
    return filteredLibrary.map(({ track, index }) => {
      const entry = playlistById.get(track.id);
      return {
        track,
        index,
        playlistIndex: entry?.playlistIndex ?? -1,
        playlistPosition: entry?.position ?? 0,
      };
    });
  }, [filteredLibrary, filteredPlaylist, mode, playlistById]);

  const stopLocateScroll = () => {
    if (locateScrollFrameRef.current !== null) {
      window.cancelAnimationFrame(locateScrollFrameRef.current);
      locateScrollFrameRef.current = null;
    }
  };

  const findRowShell = (trackId: string): HTMLElement | null => {
    const list = listRef.current;
    if (!list) {
      return null;
    }
    return (
      Array.from(list.children).find(
        (child): child is HTMLElement =>
          child instanceof HTMLElement &&
          child.classList.contains("track-shell") &&
          child.dataset.trackId === trackId,
      ) ?? null
    );
  };

  const cancelLocateRing = () => {
    locateRingAnimationsRef.current.forEach((animation) => animation.cancel());
    locateRingAnimationsRef.current = [];
  };

  const playLocateRing = (shell: HTMLElement) => {
    cancelLocateRing();
    if (
      !shell.isConnected ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    const ring = shell.querySelector<HTMLElement>(".track-locate-ring");
    const outline = ring?.querySelector<SVGRectElement>("rect");
    if (!ring || !outline) {
      return;
    }
    const duration = 800;
    const sweep = outline.animate(
      [
        { strokeDasharray: "0 200", strokeDashoffset: 0, offset: 0 },
        { strokeDasharray: "100 200", strokeDashoffset: -15, offset: 0.5 },
        { strokeDasharray: "0 200", strokeDashoffset: -126, offset: 1 },
      ],
      { duration, easing: "ease-in-out" },
    );
    const visibility = ring.animate([{ opacity: 1 }, { opacity: 1 }], { duration });
    locateRingAnimationsRef.current = [sweep, visibility];
    Promise.all([sweep.finished, visibility.finished])
      .catch(() => undefined)
      .finally(() => {
        if (locateRingAnimationsRef.current.includes(sweep)) {
          locateRingAnimationsRef.current = [];
        }
      });
  };

  const triggerSwitchBurst = () => {
    if (switchBurstTimerRef.current !== null) {
      window.clearTimeout(switchBurstTimerRef.current);
    }
    setSwitchBurst((current) => current + 1);
    switchBurstTimerRef.current = window.setTimeout(() => {
      switchBurstTimerRef.current = null;
      setSwitchBurst(0);
    }, 760);
  };

  const scrollRowToSectionCenter = (shell: HTMLElement, onSettled?: () => void) => {
    const scroll = scrollRef.current;
    const section = sectionRef.current;
    if (!scroll || !section) {
      return;
    }
    stopLocateScroll();
    const sectionBounds = section.getBoundingClientRect();
    const rowBounds = shell.getBoundingClientRect();
    const sectionCenter = sectionBounds.top + sectionBounds.height / 2;
    const target = scroll.scrollTop + rowBounds.top + rowBounds.height / 2 - sectionCenter;
    const maxScroll = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
    const destination = Math.max(0, Math.min(maxScroll, target));
    const start = scroll.scrollTop;
    const distance = destination - start;
    if (
      Math.abs(distance) < 1 ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      scroll.scrollTop = destination;
      onSettled?.();
      return;
    }
    const duration = Math.min(760, 360 + Math.abs(distance) * 0.32);
    const startedAt = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / duration);
      const eased =
        progress < 0.5
          ? 4 * progress * progress * progress
          : 1 - Math.pow(-2 * progress + 2, 3) / 2;
      scroll.scrollTop = start + distance * eased;
      if (progress < 1) {
        locateScrollFrameRef.current = window.requestAnimationFrame(step);
        return;
      }
      locateScrollFrameRef.current = null;
      scroll.scrollTop = destination;
      onSettled?.();
    };
    locateScrollFrameRef.current = window.requestAnimationFrame(step);
  };

  useEffect(() => {
    return () => {
      stopLocateScroll();
      cancelLocateRing();
      if (switchBurstTimerRef.current !== null) {
        window.clearTimeout(switchBurstTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (locateRequest === locateHandledRef.current) {
      return;
    }
    locateHandledRef.current = locateRequest;
    const track = tracks[currentIndex];
    if (!track) {
      return;
    }
    const presentInMode =
      mode === "playlist"
        ? playlist.includes(track.id)
        : tracks.some((candidate) => candidate.id === track.id);
    if (!presentInMode) {
      triggerSwitchBurst();
      return;
    }
    const needle = query.trim().toLocaleLowerCase();
    if (needle && !trackMatches(track, needle)) {
      pendingLocateIdRef.current = track.id;
      setQuery("");
      return;
    }
    const shell = findRowShell(track.id);
    if (!shell) {
      triggerSwitchBurst();
      return;
    }
    scrollRowToSectionCenter(shell, () => playLocateRing(shell));
  }, [currentIndex, locateRequest, mode, playlist, query, tracks]);

  useLayoutEffect(() => {
    const trackId = pendingLocateIdRef.current;
    if (!trackId) {
      return;
    }
    const shell = findRowShell(trackId);
    if (!shell) {
      return;
    }
    pendingLocateIdRef.current = null;
    scrollRowToSectionCenter(shell, () => playLocateRing(shell));
  }, [rows]);

  const playlistCount = playlistEntries.length;
  const playlistBytes = useMemo(
    () => playlistEntries.reduce((sum, entry) => sum + entry.track.bytes, 0),
    [playlistEntries],
  );
  const showingPlaylist = mode === "playlist";
  const hasTracks = tracks.length > 0;
  const hasResults = rows.length > 0;
  const hasPlaylist = playlistCount > 0;

  const toggleMode = () => {
    cleanupRef.current();
    reorderRef.current = null;
    pendingFlipRef.current = null;
    cancelFlipAnimations();
    setReorder(null);
    setMode((current) => (current === "library" ? "playlist" : "library"));
  };

  const movePlaylistItem = (trackId: string, direction: number) => {
    const current = playlist.indexOf(trackId);
    const target = current + direction;
    if (current < 0 || target < 0 || target >= playlist.length) {
      return;
    }
    const next = playlist.slice();
    const [moved] = next.splice(current, 1);
    if (!moved) {
      return;
    }
    next.splice(target, 0, moved);
    onReorderPlaylist(next);
  };

  const startReorder = (event: PointerEvent, fromDisplay: number) => {
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    if (reorderRef.current) {
      return;
    }
    const list = listRef.current;
    const scrollEl = scrollRef.current;
    const row = rows[fromDisplay];
    if (!list || !scrollEl || !row) {
      return;
    }
    const shells = directRowShells(list);
    const draggedShell = shells[fromDisplay];
    if (!draggedShell) {
      return;
    }
    const listRect = list.getBoundingClientRect();
    const draggedRect = draggedShell.getBoundingClientRect();
    const scrollRect = scrollEl.getBoundingClientRect();
    const items: ReorderItem[] = shells.map((shell, index) => {
      const rect = shell.getBoundingClientRect();
      return {
        playlistIndex: rows[index]?.playlistIndex ?? -1,
        center: rect.top - scrollRect.top + scrollEl.scrollTop + rect.height / 2,
      };
    });

    event.preventDefault();
    try {
      list.setPointerCapture(event.pointerId);
    } catch {}

    const session: ReorderSession = {
      pointerId: event.pointerId,
      startY: event.clientY,
      fromDisplay,
      fromPlaylistIndex: row.playlistIndex,
      targetDisplay: fromDisplay,
      startTop: draggedRect.top - (listRect.top + list.clientTop),
      rowHeight: draggedRect.height || 74,
      scrollEl,
      items,
    };
    reorderRef.current = session;
    setReorder({
      fromDisplay,
      targetDisplay: fromDisplay,
      startTop: session.startTop,
      deltaY: 0,
      rowHeight: session.rowHeight,
    });

    let cleanup = () => undefined;

    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== session.pointerId) {
        return;
      }
      const currentScrollRect = scrollEl.getBoundingClientRect();
      const pointerY = moveEvent.clientY - currentScrollRect.top + scrollEl.scrollTop;
      const others = items.filter((_, index) => index !== fromDisplay);
      let targetDisplay = others.findIndex((item) => pointerY < item.center);
      if (targetDisplay < 0) {
        targetDisplay = others.length;
      }
      targetDisplay = Math.min(Math.max(targetDisplay, 0), items.length - 1);
      if (targetDisplay !== session.targetDisplay) {
        pendingFlipRef.current = captureRowTops();
        cancelFlipAnimations();
      }
      session.targetDisplay = targetDisplay;
      setReorder({
        fromDisplay,
        targetDisplay,
        startTop: session.startTop,
        deltaY: moveEvent.clientY - session.startY,
        rowHeight: session.rowHeight,
      });
    };

    const finish = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== session.pointerId) {
        return;
      }
      cleanup();
      pendingFlipRef.current = captureRowTops();
      cancelFlipAnimations();
      setReorder(null);
      const targetItem = session.items[session.targetDisplay];
      if (
        session.targetDisplay === session.fromDisplay ||
        !targetItem ||
        session.fromPlaylistIndex < 0 ||
        targetItem.playlistIndex < 0
      ) {
        return;
      }
      const next = playlist.slice();
      const [moved] = next.splice(session.fromPlaylistIndex, 1);
      if (!moved) {
        return;
      }
      next.splice(targetItem.playlistIndex, 0, moved);
      if (next.some((id, index) => id !== playlist[index])) {
        onReorderPlaylist(next);
      }
    };

    const cancel = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== session.pointerId) {
        return;
      }
      cleanup();
      pendingFlipRef.current = captureRowTops();
      cancelFlipAnimations();
      setReorder(null);
    };

    cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      if (list.hasPointerCapture(session.pointerId)) {
        try {
          list.releasePointerCapture(session.pointerId);
        } catch {}
      }
      if (reorderRef.current === session) {
        reorderRef.current = null;
      }
      if (cleanupRef.current === cleanup) {
        cleanupRef.current = () => undefined;
      }
    };

    cleanupRef.current();
    cleanupRef.current = cleanup;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
  };

  const previewItems = useMemo<PreviewItem[]>(() => {
    if (!reorder) {
      return rows.map((_, rowIndex): PreviewItem => ({ kind: "row", rowIndex }));
    }
    const slots: Array<number | null> = Array.from({ length: rows.length }, () => null);
    for (let index = 0; index < rows.length; index += 1) {
      if (index === reorder.fromDisplay) {
        continue;
      }
      let slot = index;
      if (reorder.targetDisplay > reorder.fromDisplay) {
        if (index > reorder.fromDisplay && index <= reorder.targetDisplay) {
          slot = index - 1;
        }
      } else if (reorder.targetDisplay < reorder.fromDisplay) {
        if (index >= reorder.targetDisplay && index < reorder.fromDisplay) {
          slot = index + 1;
        }
      }
      slots[slot] = index;
    }
    return slots.map((rowIndex): PreviewItem =>
      rowIndex === null
        ? { kind: "placeholder", rowIndex: -1 }
        : { kind: "row", rowIndex },
    );
  }, [reorder, rows]);

  const draggedRow = reorder ? rows[reorder.fromDisplay] : null;

  return (
    <section
      className={`view-stage library-view ${reorder ? "is-reordering" : ""}`}
      aria-busy={loading}
      aria-label={showingPlaylist ? "播放列表" : "音乐列表"}
      ref={sectionRef}
    >
      <div className="view-meta library-heading">
        <div className="library-title">
          <div className="library-title-row">
            <h1>{showingPlaylist ? "播放列表" : "音乐列表"}</h1>
            <button
              type="button"
              className={`library-mode-switch ${switchBurst ? "is-bursting" : ""}`}
              onClick={toggleMode}
              aria-label="切换音乐列表与播放列表"
              title="切换音乐列表与播放列表"
            >
              <span className="library-mode-switch-icon">
                <span className="library-mode-switch-glyph">
                  <ArrowSwitchIcon size={16} />
                </span>
                {switchBurst ? (
                  <>
                    <span
                      key={`up-out-${switchBurst}`}
                      className="library-mode-switch-arrow is-up-out"
                      aria-hidden="true"
                    >
                      <ArrowSwitchUpIcon size={16} />
                    </span>
                    <span
                      key={`up-in-${switchBurst}`}
                      className="library-mode-switch-arrow is-up-in"
                      aria-hidden="true"
                    >
                      <ArrowSwitchUpIcon size={16} />
                    </span>
                    <span
                      key={`down-out-${switchBurst}`}
                      className="library-mode-switch-arrow is-down-out"
                      aria-hidden="true"
                    >
                      <ArrowSwitchDownIcon size={16} />
                    </span>
                    <span
                      key={`down-in-${switchBurst}`}
                      className="library-mode-switch-arrow is-down-in"
                      aria-hidden="true"
                    >
                      <ArrowSwitchDownIcon size={16} />
                    </span>
                  </>
                ) : null}
              </span>
            </button>
          </div>
          <p>
            {showingPlaylist ? (
              hasPlaylist ? (
                <>
                  共 {playlistCount} 首 · {formatBytes(playlistBytes)}
                </>
              ) : (
                "还没有加入播放列表的歌曲"
              )
            ) : hasTracks ? (
              <>
                共 {tracks.length} 首 · {formatBytes(totalBytes)}
              </>
            ) : (
              "等待音乐目录写入第一首歌曲"
            )}
          </p>
        </div>
        <div className="library-heading-tools">
          <div className="search-box">
            <SearchIcon />
            <input
              type="search"
              value={query}
              onInput={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape" && event.code !== "Escape") {
                  return;
                }
                event.preventDefault();
                event.stopPropagation();
                if (query) {
                  setQuery("");
                }
                event.currentTarget.blur();
              }}
              placeholder="搜索歌曲、艺术家或专辑"
              aria-label="搜索音乐"
              spellcheck={false}
            />
            {query ? (
              <button type="button" className="search-clear" onClick={() => setQuery("")} aria-label="清空搜索">
                ×
              </button>
            ) : null}
          </div>
          <button
            type="button"
            className="play-all"
            onClick={() => {
              if (hasPlaylist) {
                onPlayPlaylist();
              } else if (rows[0]) {
                onSelect(rows[0].index);
              }
            }}
            disabled={hasPlaylist ? false : !hasResults}
            title={hasPlaylist ? `按列表顺序播放 ${playlistCount} 首歌曲` : "按全部歌曲顺序播放"}
          >
            <PlayIcon size={16} />
            <span className="play-all-label">{hasPlaylist ? "播放列表" : "播放全部"}</span>
            {hasPlaylist ? <span className="play-all-count">{playlistCount}</span> : null}
          </button>
        </div>
      </div>

      <div className="view-scroll-shell library-scroll-shell">
        <div className="view-scroll library-scroll" ref={scrollRef}>
          {error && hasTracks ? (
            <div className="inline-error" role="alert">
              <span>{error}</span>
              <button type="button" onClick={onReload}>
                重试
              </button>
            </div>
          ) : null}

          {!hasTracks && loading ? (
            <TrackSkeleton />
          ) : !hasTracks && error ? (
            <LoadFailure message={error} onReload={onReload} />
          ) : !hasTracks ? (
            <EmptyLibrary onReload={onReload} />
          ) : showingPlaylist && !hasPlaylist ? (
            <EmptyPlaylist stale={playlist.length > 0} onBack={() => setMode("library")} />
          ) : !hasResults ? (
            <div className="no-results">
              <SearchIcon size={24} />
              <h2>没有匹配的唱片</h2>
              <p>
                换一个关键词，或清空搜索查看
                {showingPlaylist ? `播放列表的 ${playlistCount} 首音乐` : `全部 ${tracks.length} 首音乐`}。
              </p>
              <button type="button" onClick={() => setQuery("")}>
                清空搜索
              </button>
            </div>
          ) : (
            <div className="track-list" aria-label={`${rows.length} 首歌曲`} ref={listRef}>
              {previewItems.map((item) => {
                if (item.kind === "placeholder") {
                  return (
                    <div
                      key="placeholder"
                      className="track-placeholder"
                      style={{ height: reorder ? `${reorder.rowHeight}px` : undefined }}
                      aria-hidden="true"
                    />
                  );
                }
                const row = rows[item.rowIndex];
                if (!row) {
                  return null;
                }
                return (
                  <TrackRow
                    key={row.track.id}
                    track={row.track}
                    index={row.index}
                    resultIndex={item.rowIndex}
                    active={row.index === currentIndex}
                    playing={isPlaying}
                    playlistPosition={row.playlistPosition}
                    playlistMode={showingPlaylist}
                    reordering={false}
                    onSelect={onSelect}
                    onAddToPlaylist={onAddToPlaylist}
                    onRemoveFromPlaylist={onRemoveFromPlaylist}
                    onReorderStart={startReorder}
                    onReorderByKey={movePlaylistItem}
                  />
                );
              })}
              {reorder && draggedRow ? (
                <div
                  className="track-floating"
                  style={{
                    top: `${reorder.startTop}px`,
                    height: `${reorder.rowHeight}px`,
                    transform: `translateY(${reorder.deltaY}px)`,
                  }}
                  aria-hidden="true"
                  inert={true}
                >
                  <TrackRow
                    track={draggedRow.track}
                    index={draggedRow.index}
                    resultIndex={reorder.fromDisplay}
                    active={draggedRow.index === currentIndex}
                    playing={isPlaying}
                    playlistPosition={draggedRow.playlistPosition}
                    playlistMode={showingPlaylist}
                    reordering={true}
                    onSelect={onSelect}
                    onAddToPlaylist={onAddToPlaylist}
                    onRemoveFromPlaylist={onRemoveFromPlaylist}
                    onReorderStart={startReorder}
                    onReorderByKey={movePlaylistItem}
                  />
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

interface TrackRowProps {
  track: Track;
  index: number;
  resultIndex: number;
  active: boolean;
  playing: boolean;
  playlistPosition: number;
  playlistMode: boolean;
  reordering: boolean;
  onSelect: (index: number) => void;
  onAddToPlaylist: (trackId: string) => void;
  onRemoveFromPlaylist: (trackId: string) => void;
  onReorderStart: (event: PointerEvent, displayIndex: number) => void;
  onReorderByKey: (trackId: string, direction: number) => void;
}

function TrackRow({
  track,
  index,
  resultIndex,
  active,
  playing,
  playlistPosition,
  playlistMode,
  reordering,
  onSelect,
  onAddToPlaylist,
  onRemoveFromPlaylist,
  onReorderStart,
  onReorderByKey,
}: TrackRowProps) {
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef(0);
  const suppressClickRef = useRef(false);
  const gestureRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    axis: "none" | "x" | "y";
  } | null>(null);
  const queued = playlistPosition > 0;

  const resetGesture = () => {
    gestureRef.current = null;
    dragRef.current = 0;
    setDragging(false);
    setDragX(0);
  };

  const endGesture = (event: PointerEvent, commit: boolean) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) {
      return;
    }
    const button = event.currentTarget as HTMLButtonElement;
    if (button.hasPointerCapture(event.pointerId)) {
      button.releasePointerCapture(event.pointerId);
    }
    const offset = dragRef.current;
    const wasHorizontal = gesture.axis === "x";
    resetGesture();
    if (commit && wasHorizontal && Math.abs(offset) >= SWIPE_COMMIT) {
      if (offset < 0) {
        if (!playlistMode) {
          onAddToPlaylist(track.id);
        }
      } else if (queued) {
        onRemoveFromPlaylist(track.id);
      }
    }
    if (wasHorizontal) {
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 400);
    }
  };

  return (
    <div
      className={`track-shell ${queued ? "is-queued" : ""} ${reordering ? "is-reordering" : ""} ${
        dragging || reordering ? "is-interacting" : ""
      }`}
      data-track-id={track.id}
    >
      <button
        type="button"
        className={`track-row ${active ? "is-active" : ""} ${dragging ? "is-dragging" : ""}`}
        style={{ "--track-drag": `${dragX}px` } as CSSProperties}
        onClick={(event) => {
          if (suppressClickRef.current) {
            event.preventDefault();
            suppressClickRef.current = false;
            return;
          }
          onSelect(index);
        }}
        onPointerDown={(event) => {
          if (reordering) {
            return;
          }
          if (event.pointerType === "mouse" && event.button !== 0) {
            return;
          }
          gestureRef.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            axis: "none",
          };
          dragRef.current = 0;
          setDragX(0);
          setDragging(false);
        }}
        onPointerMove={(event) => {
          const gesture = gestureRef.current;
          if (!gesture || gesture.pointerId !== event.pointerId) {
            return;
          }
          const dx = event.clientX - gesture.startX;
          const dy = event.clientY - gesture.startY;
          if (gesture.axis === "none") {
            if (Math.max(Math.abs(dx), Math.abs(dy)) < 7) {
              return;
            }
            gesture.axis = Math.abs(dx) > Math.abs(dy) * 1.15 ? "x" : "y";
            if (gesture.axis === "x") {
              setDragging(true);
              event.currentTarget.setPointerCapture(event.pointerId);
            }
          }
          if (gesture.axis !== "x") {
            return;
          }
          if (event.cancelable) {
            event.preventDefault();
          }
          const limit =
            dx < 0
              ? playlistMode
                ? SWIPE_RESIST
                : SWIPE_LIMIT
              : queued
                ? SWIPE_LIMIT
                : SWIPE_RESIST;
          const nextDrag = Math.sign(dx) * Math.min(Math.abs(dx), limit);
          dragRef.current = nextDrag;
          setDragX(nextDrag);
        }}
        onPointerUp={(event) => endGesture(event, true)}
        onPointerCancel={(event) => endGesture(event, false)}
        onDragStart={(event) => event.preventDefault()}
        aria-current={active ? "true" : undefined}
        aria-label={`${active && playing ? "正在播放" : "播放"} ${track.title}${track.artist ? `，${track.artist}` : ""}${
          queued ? `，播放列表第 ${playlistPosition} 首` : ""
        }`}
      >
        <span className={`track-number ${queued ? "is-queued" : ""}`}>
          {active ? (
            <span className={`playing-bars ${playing ? "is-moving" : ""}`} aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          ) : queued ? (
            <span className="track-queue-order">{String(playlistPosition).padStart(2, "0")}</span>
          ) : (
            String(resultIndex + 1).padStart(2, "0")
          )}
        </span>
        <span className="track-cover-wrap">
          <CoverArt track={track} eager={index < 8} />
          <span className="track-cover-play" aria-hidden="true">
            <PlayIcon size={15} />
          </span>
        </span>
        <span className="track-main">
          <strong>{track.title}</strong>
          <span>{track.artist || "未知艺术家"}</span>
        </span>
        <span className="track-album">{track.album || "—"}</span>
        <span className="track-file">
          <span className="format-pill">{track.format}</span>
          <span className="track-size">{formatBytes(track.bytes)}</span>
        </span>
        <span className="track-locate-ring" aria-hidden="true">
          <svg width="100%" height="100%">
            <rect
              x="0"
              y="0"
              width="100%"
              height="100%"
              rx="12"
              ry="12"
              pathLength={126}
            />
          </svg>
        </span>
      </button>
      {playlistMode ? (
        <button
          type="button"
          className="playlist-drag"
          onPointerDown={(event) => onReorderStart(event, resultIndex)}
          onKeyDown={(event) => {
            if (event.key === "ArrowUp") {
              event.preventDefault();
              onReorderByKey(track.id, -1);
            } else if (event.key === "ArrowDown") {
              event.preventDefault();
              onReorderByKey(track.id, 1);
            }
          }}
          aria-label={`拖动调整 ${track.title} 的播放顺序`}
          title="拖动调整播放顺序"
        >
          <DragHandleIcon size={18} />
        </button>
      ) : (
        <button
          type="button"
          className={`playlist-remove ${queued ? "is-out" : ""}`}
          onClick={(event) => {
            event.stopPropagation();
            onRemoveFromPlaylist(track.id);
          }}
          tabIndex={queued ? 0 : -1}
          aria-hidden={!queued}
          aria-label={`将 ${track.title} 移出播放列表`}
          title="移出播放列表"
        >
          <ChevronRightIcon size={17} />
        </button>
      )}
    </div>
  );
}

function TrackSkeleton() {
  return (
    <div
      className="track-list track-skeleton"
      aria-label="正在加载音乐列表"
      role="status"
    >
      {Array.from({ length: 8 }, (_, index) => (
        <div className="skeleton-row" key={index}>
          <span className="skeleton-number" aria-hidden="true" />
          <span className="skeleton-cover" aria-hidden="true" />
          <span className="skeleton-main" aria-hidden="true">
            <i />
            <i />
          </span>
          <span className="skeleton-album" aria-hidden="true" />
          <span className="skeleton-file" aria-hidden="true" />
        </div>
      ))}
    </div>
  );
}

function EmptyLibrary({ onReload }: { onReload: () => void }) {
  return (
    <div className="empty-library">
      <div className="empty-record" aria-hidden="true">
        <span />
      </div>
      <span className="eyebrow">SILENT GROOVE</span>
      <h2>唱片库还是空的</h2>
      <p>把 MP3、FLAC、M4A、WAV 或 OGG 放进音乐目录，封面和内嵌 LRC 会随扫描自动出现。</p>
      <button type="button" onClick={onReload}>
        <MusicNoteIcon size={17} />
        重新扫描
      </button>
    </div>
  );
}

function EmptyPlaylist({ stale, onBack }: { stale: boolean; onBack: () => void }) {
  return (
    <div className="empty-library empty-playlist">
      <div className="empty-record" aria-hidden="true">
        <span />
      </div>
      <span className="eyebrow">PLAY ORDER</span>
      <h2>{stale ? "播放列表里的歌曲已不在曲库" : "播放列表还是空的"}</h2>
      <p>
        {stale
          ? "曲库变化后这些曲目已不可用，回到音乐列表可以重新选择。"
          : "在音乐列表里向左滑动歌曲，就能按滑动顺序加入播放列表。"}
      </p>
      <button type="button" onClick={onBack}>
        <MusicNoteIcon size={17} />
        返回音乐列表
      </button>
    </div>
  );
}

function LoadFailure({ message, onReload }: { message: string; onReload: () => void }) {
  return (
    <div className="empty-library" role="alert">
      <div className="empty-record" aria-hidden="true">
        <span />
      </div>
      <span className="eyebrow">CONNECTION LOST</span>
      <h2>唱片库没有响应</h2>
      <p>{message}</p>
      <button type="button" onClick={onReload}>
        重新连接
      </button>
    </div>
  );
}
