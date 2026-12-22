const listeners = new Set<(active: boolean) => void>();

let active = true;
let initialized = false;
let pageShown = true;

function computeActive(): boolean {
  if (typeof document === "undefined") {
    return true;
  }
  return pageShown && document.visibilityState === "visible";
}

function sync(): void {
  if (typeof document === "undefined") {
    return;
  }
  const next = computeActive();
  if (next === active) {
    return;
  }
  active = next;
  document.documentElement.dataset.visuals = active ? "running" : "paused";
  for (const listener of [...listeners]) {
    listener(active);
  }
}

function onPageShow(): void {
  pageShown = true;
  sync();
}

function onPageHide(): void {
  pageShown = false;
  sync();
}

export function isVisualActivityActive(): boolean {
  return active;
}

export function subscribeVisualActivity(listener: (active: boolean) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Visuals keep running only while the browser reports the page as visible.
 * Window focus is intentionally not considered: a visible page keeps animating
 * even when another window has focus. Audio playback is deliberately untouched;
 * this gate only drives rendering.
 */
export function initVisualActivity(): void {
  if (initialized || typeof window === "undefined" || typeof document === "undefined") {
    return;
  }
  initialized = true;
  active = computeActive();
  document.documentElement.dataset.visuals = active ? "running" : "paused";
  document.addEventListener("visibilitychange", sync);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("pagehide", onPageHide);
}
