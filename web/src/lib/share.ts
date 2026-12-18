const TRACK_PARAM = "track";
const TRACK_ID_PATTERN = /^[0-9a-f]{20}$/i;

function readSharedTrackId(search: string): string | null {
  const value = new URLSearchParams(search).get(TRACK_PARAM)?.trim() ?? "";
  return TRACK_ID_PATTERN.test(value) ? value.toLowerCase() : null;
}

export function consumeSharedTrackId(): string | null {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(TRACK_PARAM)) {
    return null;
  }
  const trackId = readSharedTrackId(url.search);
  url.searchParams.delete(TRACK_PARAM);
  try {
    window.history.replaceState(
      window.history.state,
      "",
      `${url.pathname}${url.search}${url.hash}`,
    );
  } catch {}
  return trackId;
}

export function sharedTrackURL(trackId: string): string {
  const url = new URL(document.baseURI);
  url.searchParams.set(TRACK_PARAM, trackId);
  return url.toString();
}

export async function copyTrackLink(trackId: string): Promise<boolean> {
  return copyText(sharedTrackURL(trackId));
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "0";
  textarea.style.left = "0";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  textarea.setSelectionRange(0, text.length);
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {}
  textarea.remove();
  return copied;
}
