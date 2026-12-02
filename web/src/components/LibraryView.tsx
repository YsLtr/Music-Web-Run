import type { CSSProperties } from "preact";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { formatBytes } from "../lib/format";
import type { Track } from "../types";
import { CoverArt } from "./CoverArt";
import { ChevronRightIcon, MusicNoteIcon, PlayIcon, SearchIcon, SparkIcon } from "./Icons";

const SWIPE_COMMIT = 54;
const SWIPE_LIMIT = 108;
const SWIPE_RESIST = 34;

interface LibraryViewProps {
  tracks: Track[];
  totalBytes: number;
  currentIndex: number;
  isPlaying: boolean;
  loading: boolean;
  error: string | null;
  playlist: string[];
  initialScrollTop: () => number;
  onSelect: (index: number) => void;
  onPlayPlaylist: () => void;
  onAddToPlaylist: (trackId: string) => void;
  onRemoveFromPlaylist: (trackId: string) => void;
  onScrollTopChange: (scrollTop: number) => void;
  onReload: () => void;
}
export function LibraryView({
  tracks,
  totalBytes,
  currentIndex,
  isPlaying,
  loading,
  error,
  playlist,
  initialScrollTop,
  onSelect,
  onPlayPlaylist,
  onAddToPlaylist,
  onRemoveFromPlaylist,
  onScrollTopChange,
  onReload,
}: LibraryViewProps) {
  const [query, setQuery] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const indexed = tracks.map((track, index) => ({ track, index }));
    if (!needle) {
      return indexed;
    }
    return indexed.filter(({ track }) => {
      const haystack = [track.title, track.artist, track.album, track.format].filter(Boolean).join(" ").toLocaleLowerCase();
      return haystack.includes(needle);
    });
  }, [query, tracks]);

  const playlistPositions = useMemo(() => {
    const positions = new Map<string, number>();
    playlist.forEach((trackId, index) => positions.set(trackId, index + 1));
    return positions;
  }, [playlist]);

  const hasTracks = tracks.length > 0;
  const hasResults = filtered.length > 0;
  const hasPlaylist = playlist.length > 0;

  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (!node) {
      return;
    }
    node.scrollTop = initialScrollTop();
    return () => onScrollTopChange(node.scrollTop);
  }, [initialScrollTop, onScrollTopChange]);

  return (
    <section className="view-stage library-view" aria-busy={loading} aria-label="音乐列表">
      <div className="view-meta library-heading">
        <div className="library-title">
          <span className="eyebrow">
            <SparkIcon />
            THE COLLECTION
          </span>
          <h1>音乐列表</h1>
          <p>
            {hasTracks ? (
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
              } else if (filtered[0]) {
                onSelect(filtered[0].index);
              }
            }}
            disabled={hasPlaylist ? false : !hasResults}
            title={hasPlaylist ? `按列表顺序播放 ${playlist.length} 首歌曲` : "按全部歌曲顺序播放"}
          >
            <PlayIcon size={16} />
            <span className="play-all-label">{hasPlaylist ? "播放列表" : "播放全部"}</span>
            {hasPlaylist ? <span className="play-all-count">{playlist.length}</span> : null}
          </button>
        </div>
      </div>

      <div className="view-scroll-shell library-scroll-shell">
        <div
          className="view-scroll library-scroll"
          ref={scrollRef}
          onScroll={(event) => onScrollTopChange(event.currentTarget.scrollTop)}
        >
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
          ) : !hasResults ? (
            <div className="no-results">
              <SearchIcon size={24} />
              <h2>没有匹配的唱片</h2>
              <p>换一个关键词，或清空搜索查看全部 {tracks.length} 首音乐。</p>
              <button type="button" onClick={() => setQuery("")}>
                清空搜索
              </button>
            </div>
          ) : (
            <div className="track-list" aria-label={`${filtered.length} 首歌曲`}>
              {filtered.map(({ track, index }, resultIndex) => (
                <TrackRow
                  key={track.id}
                  track={track}
                  index={index}
                  resultIndex={resultIndex}
                  active={index === currentIndex}
                  playing={isPlaying}
                  playlistPosition={playlistPositions.get(track.id) ?? 0}
                  onSelect={onSelect}
                  onAddToPlaylist={onAddToPlaylist}
                  onRemoveFromPlaylist={onRemoveFromPlaylist}
                />
              ))}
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
  onSelect: (index: number) => void;
  onAddToPlaylist: (trackId: string) => void;
  onRemoveFromPlaylist: (trackId: string) => void;
}

function TrackRow({
  track,
  index,
  resultIndex,
  active,
  playing,
  playlistPosition,
  onSelect,
  onAddToPlaylist,
  onRemoveFromPlaylist,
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
        onAddToPlaylist(track.id);
      } else if (offset > 0 && queued) {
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
    <div className={`track-shell ${queued ? "is-queued" : ""}`}>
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
            dx < 0 || (dx > 0 && queued) ? SWIPE_LIMIT : SWIPE_RESIST;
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
          <span>{formatBytes(track.bytes)}</span>
        </span>
        <span className="track-tail">
          {active && playing ? <span className="now-label">PLAYING</span> : <PlayIcon size={14} />}
        </span>
      </button>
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
          <span className="skeleton-tail" aria-hidden="true" />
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
