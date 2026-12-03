import type { CoverSize, LibraryResponse, Track } from "../types";

const API_ROOT = new URL("api/", document.baseURI);

function apiURL(path: string): URL {
  return new URL(path, API_ROOT);
}
export function coverURL(track: Track, size: CoverSize = "thumb"): string {
  const url = apiURL(`tracks/${track.id}/cover`);
  url.searchParams.set("size", size);
	url.searchParams.set("v", track.coverRevision || track.revision);
  return url.toString();
}

export function audioURL(track: Track): string {
  const url = apiURL(`tracks/${track.id}/audio`);
  const revision = track.format.toUpperCase() === "WAV" ? `${track.revision}-trim` : track.revision;
  url.searchParams.set("v", revision);
  return url.toString();
}

export function recordPlay(track: Track): void {
  const url = apiURL(`tracks/${track.id}/play`);
  void fetch(url, {
    method: "POST",
    headers: { Accept: "application/json" },
    cache: "no-store",
    keepalive: true,
  }).catch(() => undefined);
}

export async function fetchLibrary(signal?: AbortSignal): Promise<LibraryResponse> {
  const response = await fetch(apiURL("library"), {
    headers: { Accept: "application/json" },
    cache: "no-cache",
    signal,
  });
  if (!response.ok) {
    throw new Error(`音乐列表加载失败 (${response.status})`);
  }
  const data = (await response.json()) as LibraryResponse;
  if (!Array.isArray(data.tracks)) {
    throw new Error("音乐列表格式不正确");
  }
  return data;
}

export async function fetchLyrics(track: Track, signal?: AbortSignal): Promise<string | null> {
  if (!track.hasLyrics) {
    return null;
  }
  const url = apiURL(`tracks/${track.id}/lyrics`);
  url.searchParams.set("v", track.revision);
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    signal,
  });
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`歌词加载失败 (${response.status})`);
  }
  const data = (await response.json()) as { content?: string };
  return typeof data.content === "string" ? data.content : null;
}
