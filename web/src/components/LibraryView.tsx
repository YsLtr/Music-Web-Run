import { useMemo, useState } from "preact/hooks";
import { formatBytes } from "../lib/format";
import type { Track } from "../types";
import { CoverArt } from "./CoverArt";
import { MusicNoteIcon, PlayIcon, SearchIcon, SparkIcon } from "./Icons";

interface LibraryViewProps {
  tracks: Track[];
  totalBytes: number;
  currentIndex: number;
  isPlaying: boolean;
  loading: boolean;
  error: string | null;
  onSelect: (index: number) => void;
  onReload: () => void;
}
export function LibraryView({
  tracks,
  totalBytes,
  currentIndex,
  isPlaying,
  loading,
  error,
  onSelect,
  onReload,
}: LibraryViewProps) {
  const [query, setQuery] = useState("");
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

  const hasTracks = tracks.length > 0;
  const hasResults = filtered.length > 0;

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
            onClick={() => filtered[0] && onSelect(filtered[0].index)}
            disabled={!hasResults}
          >
            <PlayIcon size={16} />
            播放全部
          </button>
        </div>
      </div>

      <div className="view-scroll-shell library-scroll-shell">
        <div className="view-scroll library-scroll">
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
                  onSelect={onSelect}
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
  onSelect: (index: number) => void;
}

function TrackRow({ track, index, resultIndex, active, playing, onSelect }: TrackRowProps) {
  return (
    <button
      type="button"
      className={`track-row ${active ? "is-active" : ""}`}
      onClick={() => onSelect(index)}
      aria-current={active ? "true" : undefined}
      aria-label={`${active && playing ? "正在播放" : "播放"} ${track.title}${track.artist ? `，${track.artist}` : ""}`}
    >
      <span className="track-number">
        {active ? (
          <span className={`playing-bars ${playing ? "is-moving" : ""}`} aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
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
      <p>把 MP3、FLAC、M4A 或 OGG 放进音乐目录，封面和内嵌 LRC 会随扫描自动出现。</p>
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
