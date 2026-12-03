const PREFETCH_TIMEOUT_MS = 5 * 60 * 1000;
const PREFETCH_MAX_ATTEMPTS = 3;
const PREFETCH_RETRY_BASE_MS = 300;
const PREFETCH_RETRY_MAX_MS = 1500;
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

function parseContentRange(value) {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(value?.trim() ?? "");
  if (!match) {
    return null;
  }
  return {
    start: Number(match[1]),
    end: Number(match[2]),
    total: Number(match[3]),
  };
}

function prefetchError(message, retryable) {
  const error = new Error(message);
  error.retryable = retryable;
  return error;
}

function retryableStatus(status) {
  return (
    status === 408 ||
    status === 425 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504
  );
}

function canRetry(error, state) {
  if (state.cancelled || error?.name === "AbortError") {
    return false;
  }
  return error?.retryable !== false;
}

function retryDelay(attempt) {
  const base = Math.min(
    PREFETCH_RETRY_BASE_MS * 2 ** (attempt - 1),
    PREFETCH_RETRY_MAX_MS,
  );
  return base + Math.floor(Math.random() * 100);
}

function wait(ms) {
  return new Promise((resolve) => self.setTimeout(resolve, ms));
}

async function readPrefixAttempt(state) {
  const start = state.totalBytes > 0 ? state.prefixBytes : 0;
  if (start >= state.limit) {
    state.fileComplete = state.prefixBytes >= state.totalBytes;
    return;
  }

  const response = await fetch(state.url, {
    headers: { Range: `bytes=${start}-${state.limit - 1}` },
    cache: "default",
    signal: state.controller.signal,
  });
  if (response.status !== 206 || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    throw prefetchError(
      `audio prefetch failed (${response.status})`,
      response.status === 206 || retryableStatus(response.status),
    );
  }
  const range = parseContentRange(response.headers.get("Content-Range"));
  if (!range || range.start !== start || range.total <= 0 || range.end > state.limit - 1) {
    await response.body.cancel().catch(() => undefined);
    throw prefetchError("audio prefetch returned an unexpected range", false);
  }
  if (state.totalBytes > 0) {
    const etag = state.headers.get("etag");
    const nextETag = response.headers.get("etag");
    if (range.total !== state.totalBytes || (etag && nextETag && etag !== nextETag)) {
      await response.body.cancel().catch(() => undefined);
      throw prefetchError("audio prefetch changed during retry", false);
    }
  }
  if (start === 0) {
    state.status = response.status;
    state.statusText = response.statusText;
    state.headers = response.headers;
    state.totalBytes = range.total;
  }
  state.reader = response.body.getReader();
  state.readyResolve?.();

  try {
    while (!state.cancelled && !state.claimed && state.prefixBytes < state.limit) {
      const chunk = await state.reader.read();
      if (chunk.done) {
        state.fileComplete = state.prefixBytes >= state.totalBytes;
        break;
      }
      if (chunk.value?.byteLength) {
        state.chunks.push(chunk.value);
        state.prefixBytes += chunk.value.byteLength;
      }
    }
  } finally {
    const reader = state.reader;
    state.reader = null;
    await reader?.cancel("prefix complete").catch(() => undefined);
  }
  if (!state.fileComplete) {
    state.fileComplete = state.prefixBytes >= state.totalBytes;
  }
}

async function fillPrefix(state) {
  let attempt = 0;
  let lastError = null;
  while (!state.cancelled) {
    if (state.claimed) {
      if (lastError) {
        throw lastError;
      }
      return;
    }
    attempt += 1;
    try {
      await readPrefixAttempt(state);
      return;
    } catch (error) {
      if (state.cancelled) {
        return;
      }
      lastError = error;
      if (
        state.claimed ||
        attempt >= PREFETCH_MAX_ATTEMPTS ||
        !canRetry(error, state)
      ) {
        throw error;
      }
      await wait(retryDelay(attempt));
    }
  }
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
    totalBytes: 0,
    fileComplete: false,
    reader: null,
    controller: new AbortController(),
    status: 200,
    statusText: "OK",
    headers: new Headers(),
    cancelled: false,
    claimed: false,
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
    await fillPrefix(state);
    state.pauseResolve?.();
    if (state.cancelled || state.claimed) {
      return;
    }
    await state.lifecyclePromise;
  } catch (error) {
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

async function fetchRemainder(state, offset, remainder) {
  let attempt = 0;
  while (!state.cancelled) {
    attempt += 1;
    const controller = new AbortController();
    remainder.controller = controller;
    remainder.reader = null;
    try {
      const response = await fetch(state.url, {
        headers: { Range: `bytes=${offset}-` },
        cache: "default",
        signal: controller.signal,
      });
      const range = parseContentRange(response.headers.get("Content-Range"));
      const etag = state.headers.get("etag");
      const nextETag = response.headers.get("etag");
      if (
        response.status !== 206 ||
        !response.body ||
        !range ||
        range.start !== offset ||
        range.end !== state.totalBytes - 1 ||
        range.total !== state.totalBytes ||
        (etag && nextETag && etag !== nextETag)
      ) {
        await response.body?.cancel().catch(() => undefined);
        throw prefetchError(
          "cannot continue audio prefetch",
          response.status === 206 || retryableStatus(response.status),
        );
      }
      const reader = response.body.getReader();
      remainder.reader = reader;
      return { controller, reader };
    } catch (error) {
      controller.abort();
      if (attempt >= PREFETCH_MAX_ATTEMPTS || !canRetry(error, state)) {
        throw error;
      }
      await wait(retryDelay(attempt));
    }
  }
  throw prefetchError("audio prefetch cancelled", false);
}

async function servePrefetch(request, state) {
  state.claimed = true;
  prefetches.delete(state.url);
  state.lifecycleResolve?.();

  try {
    await state.readyPromise;
    await state.pausePromise;
    if (state.cancelled || state.totalBytes <= 0) {
      return fetch(request);
    }

    const offset = Math.min(state.prefixBytes, state.totalBytes);
    const remainder = { controller: null, reader: null };

    const headers = new Headers();
    for (const name of [
      "accept-ranges",
      "access-control-allow-origin",
      "cache-control",
      "content-disposition",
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
    headers.set("Content-Length", String(state.totalBytes));

    const hasRange = Boolean(request.headers.get("Range"));
    if (hasRange) {
      headers.set("Content-Range", `bytes 0-${state.totalBytes - 1}/${state.totalBytes}`);
    }
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of state.chunks) {
          controller.enqueue(chunk);
        }
        state.chunks.length = 0;
        if (!state.fileComplete && offset < state.totalBytes) {
          void pump(state, controller, remainder, offset);
        } else {
          controller.close();
        }
      },
      cancel(reason) {
        state.cancelled = true;
        state.controller.abort();
        remainder.controller?.abort();
        remainder.reader?.cancel(reason).catch(() => undefined);
      },
    });
    return new Response(stream, {
      status: hasRange ? 206 : 200,
      statusText: hasRange ? "Partial Content" : "OK",
      headers,
    });
  } catch {
    return fetch(request);
  }
}

async function reconnectRemainder(state, offset, remainder) {
  remainder.reader?.cancel("reconnect").catch(() => undefined);
  remainder.controller?.abort();
  const next = await fetchRemainder(state, offset, remainder);
  remainder.controller = next.controller;
  remainder.reader = next.reader;
  return next.reader;
}

async function pump(state, controller, remainder, offset) {
  let reader = remainder.reader;
  let reconnects = 0;
  try {
    if (!reader) {
      const next = await fetchRemainder(state, offset, remainder);
      remainder.controller = next.controller;
      remainder.reader = next.reader;
      reader = next.reader;
    }
    while (true) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch (error) {
        if (state.cancelled || reconnects >= PREFETCH_MAX_ATTEMPTS) {
          throw error;
        }
        reconnects += 1;
        reader = await reconnectRemainder(state, offset, remainder);
        continue;
      }
      if (chunk.done) {
        if (offset >= state.totalBytes) {
          controller.close();
          return;
        }
        if (reconnects >= PREFETCH_MAX_ATTEMPTS) {
          throw prefetchError("audio prefetch ended before completion", true);
        }
        reconnects += 1;
        reader = await reconnectRemainder(state, offset, remainder);
        continue;
      }
      if (chunk.value?.byteLength) {
        controller.enqueue(chunk.value);
        offset += chunk.value.byteLength;
      }
    }
  } catch (error) {
    if (!state.cancelled) {
      controller.error(error);
    }
  }
}
