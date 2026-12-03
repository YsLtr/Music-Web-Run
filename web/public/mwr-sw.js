const PREFETCH_TIMEOUT_MS = 5 * 60 * 1000;
const prefetches = new Map();

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") {
    return;
  }
  if (data.type === "mwr-audio-prefetch") {
    event.waitUntil(startPrefetch(data));
  } else if (data.type === "mwr-audio-prefetch-cancel") {
    cancelPrefetch(data.url);
  } else if (data.type === "mwr-claim") {
    event.waitUntil(self.clients.claim());
  }
});

self.addEventListener("fetch", (event) => {
  const state = prefetches.get(event.request.url);
  if (!state || event.request.method !== "GET") {
    return;
  }
  const range = event.request.headers.get("range")?.trim().toLowerCase() ?? "";
  if (range && range !== "bytes=0-") {
    return;
  }
  event.respondWith(servePrefetch(event.request, state));
});

function cancelPrefetch(url) {
  const state = prefetches.get(url);
  if (!state) {
    return;
  }
  state.cancelled = true;
  state.controller.abort();
  state.reader?.cancel("cancelled").catch(() => undefined);
  state.lifecycleResolve?.();
  prefetches.delete(url);
}

async function startPrefetch(data) {
  const url = typeof data.url === "string" ? data.url : "";
  const limit = Math.max(1, Math.min(Number(data.limit) || 0, 10 * 1024 * 1024));
  if (!url || prefetches.has(url)) {
    return;
  }

  const state = {
    url,
    limit,
    chunks: [],
    prefixBytes: 0,
    reader: null,
    controller: new AbortController(),
    status: 200,
    statusText: "OK",
    headers: new Headers(),
    cancelled: false,
    claimed: false,
    done: false,
    error: null,
    readyResolve: null,
    readyReject: null,
    pauseResolve: null,
    lifecycleResolve: null,
    timeout: 0,
  };
  state.readyPromise = new Promise((resolve, reject) => {
    state.readyResolve = resolve;
    state.readyReject = reject;
  });
  state.readyPromise.catch(() => undefined);
  state.pausePromise = new Promise((resolve) => {
    state.pauseResolve = resolve;
  });
  state.lifecyclePromise = new Promise((resolve) => {
    state.lifecycleResolve = resolve;
  });
  state.timeout = self.setTimeout(() => {
    if (!state.claimed) {
      cancelPrefetch(url);
    }
  }, PREFETCH_TIMEOUT_MS);
  prefetches.set(url, state);

  try {
    const response = await fetch(url, {
      headers: { Range: "bytes=0-" },
      cache: "default",
      signal: state.controller.signal,
    });
    if (!response.ok || !response.body) {
      throw new Error(`audio prefetch failed (${response.status})`);
    }
    const contentRange = response.headers.get("Content-Range");
    if (response.status === 206 && contentRange) {
      const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(contentRange.trim());
      if (!match || match[1] !== "0" || (match[3] !== "*" && match[2] !== String(Number(match[3]) - 1))) {
        throw new Error("audio prefetch returned a partial range");
      }
    }
    state.status = response.status;
    state.statusText = response.statusText;
    state.headers = response.headers;
    state.reader = response.body.getReader();
    state.readyResolve?.();

    while (!state.cancelled && !state.claimed && state.prefixBytes < state.limit) {
      const chunk = await state.reader.read();
      if (chunk.done) {
        state.done = true;
        break;
      }
      if (chunk.value?.byteLength) {
        state.chunks.push(chunk.value);
        state.prefixBytes += chunk.value.byteLength;
      }
    }
    state.pauseResolve?.();
    if (state.cancelled || state.claimed) {
      return;
    }
    await state.lifecyclePromise;
  } catch (error) {
    state.error = error;
    state.readyReject?.(error);
    state.pauseResolve?.();
    if (!state.claimed) {
      prefetches.delete(url);
    }
    state.lifecycleResolve?.();
  } finally {
    self.clearTimeout(state.timeout);
  }
}

async function servePrefetch(request, state) {
  state.claimed = true;
  prefetches.delete(state.url);
  state.lifecycleResolve?.();

  try {
    await state.readyPromise;
    await state.pausePromise;
    if (state.cancelled || !state.reader) {
      return fetch(request);
    }

    const headers = new Headers();
    for (const name of [
      "accept-ranges",
      "access-control-allow-origin",
      "cache-control",
      "content-disposition",
      "content-length",
      "content-range",
      "content-type",
      "etag",
      "last-modified",
      "vary",
    ]) {
      const value = state.headers.get(name);
      if (value) {
        headers.set(name, value);
      }
    }

    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of state.chunks) {
          controller.enqueue(chunk);
        }
        state.chunks.length = 0;
        void pump(state, controller);
      },
      cancel(reason) {
        state.cancelled = true;
        state.controller.abort();
        state.reader?.cancel(reason).catch(() => undefined);
      },
    });
    return new Response(stream, {
      status: state.status,
      statusText: state.statusText,
      headers,
    });
  } catch {
    return fetch(request);
  }
}

async function pump(state, controller) {
  try {
    while (true) {
      const chunk = await state.reader.read();
      if (chunk.done) {
        controller.close();
        return;
      }
      if (chunk.value?.byteLength) {
        controller.enqueue(chunk.value);
      }
    }
  } catch (error) {
    controller.error(error);
  }
}
