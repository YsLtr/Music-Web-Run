import { useEffect, useState } from "preact/hooks";
import { coverURL } from "./api";
import type { CoverSize, Track } from "../types";

const MAX_OBJECT_URLS = 12;
const objectURLs = new Map<string, string>();
const pending = new Map<string, Promise<string>>();
const recency: string[] = [];

function touch(url: string): void {
  const index = recency.indexOf(url);
  if (index >= 0) {
    recency.splice(index, 1);
  }
  recency.push(url);
}

function remember(url: string, objectURL: string): void {
  objectURLs.set(url, objectURL);
  touch(url);
  while (recency.length > MAX_OBJECT_URLS) {
    const stale = recency.shift();
    if (!stale) {
      break;
    }
    const staleURL = objectURLs.get(stale);
    if (staleURL) {
      URL.revokeObjectURL(staleURL);
      objectURLs.delete(stale);
    }
  }
}

export function loadCoverObjectURL(url: string): Promise<string> {
  const cached = objectURLs.get(url);
  if (cached) {
    touch(url);
    return Promise.resolve(cached);
  }
  const inFlight = pending.get(url);
  if (inFlight) {
    return inFlight;
  }

  const request = fetch(url, { cache: "default" })
    .then(async (response) => {
      if (!response.ok) {
        throw new Error(`cover request failed (${response.status})`);
      }
      const contentType = response.headers.get("Content-Type")?.toLowerCase() ?? "";
      if (contentType.startsWith("text/html")) {
        throw new Error("cover request returned HTML");
      }
      const blob = await response.blob();
      if (blob.size === 0) {
        throw new Error("cover response is empty");
      }
      const objectURL = URL.createObjectURL(blob);
      remember(url, objectURL);
      return objectURL;
    })
    .finally(() => {
      if (pending.get(url) === request) {
        pending.delete(url);
      }
    });
  pending.set(url, request);
  return request;
}

export function preloadCover(track: Track | null | undefined, size: CoverSize = "large"): void {
  if (!track?.hasCover) {
    return;
  }
  void loadCoverObjectURL(coverURL(track, size)).catch(() => undefined);
}

export function useCoverObjectURL(track: Track | null | undefined, size: CoverSize = "large"): string {
  const url = track?.hasCover ? coverURL(track, size) : "";
  const [source, setSource] = useState("");

  useEffect(() => {
    if (!url) {
      setSource("");
      return;
    }
    const cached = objectURLs.get(url);
    if (cached) {
      touch(url);
      setSource(cached);
      return;
    }

    let active = true;
    setSource("");
    loadCoverObjectURL(url)
      .then((nextURL) => {
        if (active) {
          setSource(nextURL);
        }
      })
      .catch(() => {
        if (active) {
          setSource("");
        }
      });
    return () => {
      active = false;
    };
  }, [url]);

  return source;
}
