import type { RGB, Theme } from "./colors";

let appliedAccent = "";

export function applyThemeIcon(theme: Theme): void {
  if (theme.accentHex === appliedAccent) {
    return;
  }

  const highlight = rgbToHex(mixWithWhite(theme.accent, 0.38));
  const shadow = rgbToHex(scale(theme.accent, 0.78));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <radialGradient id="g" cx=".35" cy=".3" r=".8">
      <stop offset="0" stop-color="${highlight}"/>
      <stop offset="1" stop-color="${shadow}"/>
    </radialGradient>
  </defs>
  <rect width="64" height="64" rx="14" fill="#141719"/>
  <circle cx="32" cy="32" r="21" fill="#0b0e10" stroke="#f1eadf" stroke-opacity=".18"/>
  <circle cx="32" cy="32" r="15" fill="none" stroke="#f1eadf" stroke-opacity=".11"/>
  <circle cx="32" cy="32" r="9.5" fill="url(#g)"/>
  <circle cx="32" cy="32" r="2.2" fill="#141719"/>
  <path d="M46 47h7M49.5 43.5v7" stroke="${highlight}" stroke-width="1.6" stroke-linecap="round"/>
</svg>`;

  let link = document.querySelector<HTMLLinkElement>("link[data-roxy-icon]");
  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    link.type = "image/svg+xml";
    link.dataset.roxyIcon = "";
    document.head.append(link);
  }

  link.href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  appliedAccent = theme.accentHex;
}

function mixWithWhite(rgb: RGB, amount: number): RGB {
  return rgb.map((channel) => Math.round(channel + (255 - channel) * amount)) as RGB;
}

function scale(rgb: RGB, amount: number): RGB {
  return rgb.map((channel) => Math.round(channel * amount)) as RGB;
}

function rgbToHex(rgb: RGB): string {
  return `#${rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}
