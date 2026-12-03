let registrationPromise: Promise<ServiceWorkerRegistration | null> | null = null;

function workerURL(): URL {
  return new URL("mwr-sw.js", document.baseURI);
}

export function registerAudioPrefetchWorker(): void {
  if (!("serviceWorker" in navigator)) {
    return;
  }
  if (!registrationPromise) {
    registrationPromise = navigator.serviceWorker
      .register(workerURL(), {
        scope: new URL("./", document.baseURI).pathname,
        updateViaCache: "none",
      })
      .then(async (registration) => {
        const ready = await Promise.race([
          navigator.serviceWorker.ready,
          new Promise<null>((resolve) => {
            window.setTimeout(() => resolve(null), 2000);
          }),
        ]);
        ready?.active?.postMessage({ type: "mwr-claim" });
        return registration;
      })
      .catch(() => null);
  }
}

async function activeRegistration(): Promise<ServiceWorkerRegistration | null> {
  registerAudioPrefetchWorker();
  const registration = await registrationPromise;
  if (!registration?.active) {
    return null;
  }
  if (!navigator.serviceWorker.controller) {
    registration.active.postMessage({ type: "mwr-claim" });
    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, 1000);
      navigator.serviceWorker.addEventListener(
        "controllerchange",
        () => {
          window.clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
  }
  return navigator.serviceWorker.controller ? registration : null;
}

export async function prefetchAudioInWorker(url: string, limit: number): Promise<boolean> {
  const registration = await activeRegistration();
  if (!registration?.active) {
    return false;
  }
  registration.active.postMessage({
    type: "mwr-audio-prefetch",
    url,
    limit,
  });
  return true;
}

export function cancelAudioPrefetchInWorker(url: string): void {
  if (!registrationPromise) {
    return;
  }
  void registrationPromise.then((registration) => {
    registration?.active?.postMessage({
      type: "mwr-audio-prefetch-cancel",
      url,
    });
  });
}
