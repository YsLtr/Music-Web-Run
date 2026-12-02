import type { LyricDocument, Track } from "../types";
import { fetchLyrics } from "./api";
import { parseLRC } from "./lrc";

const LYRIC_CACHE_LIMIT = 24;
const lyricCache = new Map<string, LyricDocument | null>();
const pendingLyrics = new Map<string, Promise<LyricDocument | null>>();

function lyricCacheKey(track: Track): string {
  return `${track.id}@${track.revision}`;
}

function rememberLyrics(track: Track, document: LyricDocument | null): void {
  const key = lyricCacheKey(track);
  lyricCache.delete(key);
  lyricCache.set(key, document);
  while (lyricCache.size > LYRIC_CACHE_LIMIT) {
    const oldest = lyricCache.keys().next();
    if (oldest.done) {
      break;
    }
    lyricCache.delete(oldest.value);
  }
}

export function getCachedLyrics(track: Track): LyricDocument | null | undefined {
  return lyricCache.get(lyricCacheKey(track));
}

export function loadLyrics(track: Track): Promise<LyricDocument | null> {
  const key = lyricCacheKey(track);
  if (lyricCache.has(key)) {
    return Promise.resolve(lyricCache.get(key) ?? null);
  }
  const pending = pendingLyrics.get(key);
  if (pending) {
    return pending;
  }

  let request: Promise<LyricDocument | null>;
  request = fetchLyrics(track)
    .then((raw) => {
      const document = raw ? parseLRC(raw) : null;
      rememberLyrics(track, document);
      return document;
    })
    .finally(() => {
      if (pendingLyrics.get(key) === request) {
        pendingLyrics.delete(key);
      }
    });
  pendingLyrics.set(key, request);
  return request;
}

export function prefetchLyrics(track: Track): void {
  if (!track.hasLyrics) {
    return;
  }
  const key = lyricCacheKey(track);
  if (lyricCache.has(key) || pendingLyrics.has(key)) {
    return;
  }
  void loadLyrics(track).catch(() => undefined);
}
