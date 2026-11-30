export type RGB = [number, number, number];

export interface Theme {
  accent: RGB;
  secondary: RGB;
  accentHex: string;
  accentRgb: string;
  secondaryHex: string;
  secondaryRgb: string;
  onAccent: string;
}

export type ThemeVariables = {
  "--accent": string;
  "--accent-rgb": string;
  "--secondary": string;
  "--secondary-rgb": string;
  "--on-accent": string;
};

const ROXY_HAIR: RGB = [65, 162, 202];
const ROXY_HAIR_LIGHT: RGB = [126, 210, 230];
const cache = new Map<string, Theme>();

export const defaultTheme: Theme = makeTheme(ROXY_HAIR, ROXY_HAIR_LIGHT);

export function themeVariables(theme: Theme): ThemeVariables {
  return {
    "--accent": theme.accentHex,
    "--accent-rgb": theme.accentRgb,
    "--secondary": theme.secondaryHex,
    "--secondary-rgb": theme.secondaryRgb,
    "--on-accent": theme.onAccent,
  };
}

export async function extractTheme(url: string): Promise<Theme> {
  const cached = cache.get(url);
  if (cached) {
    return cached;
  }

  const image = new Image();
  image.crossOrigin = "anonymous";
  image.decoding = "async";
  image.src = url;
  await image.decode();

  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    return defaultTheme;
  }
  context.drawImage(image, 0, 0, size, size);
  const pixels = context.getImageData(0, 0, size, size).data;

  let countedPixels = 0;
  let redTotal = 0;
  let greenTotal = 0;
  let blueTotal = 0;

  for (let index = 0; index < pixels.length; index += 4) {
    const alpha = pixels[index + 3];
    if (alpha < 180) {
      continue;
    }
    const red = pixels[index];
    const green = pixels[index + 1];
    const blue = pixels[index + 2];
    const [, , lightness] = rgbToHsl(red, green, blue);
    if (lightness < 0.045 || lightness > 0.965) {
      continue;
    }
    countedPixels += 1;
    redTotal += red;
    greenTotal += green;
    blueTotal += blue;
  }

  if (countedPixels < 16) {
    return defaultTheme;
  }

  const [hue, averageSaturation, averageLightness] = rgbToHsl(
    redTotal / countedPixels,
    greenTotal / countedPixels,
    blueTotal / countedPixels,
  );
  if (averageSaturation < 0.018) {
    return defaultTheme;
  }
  const accent = hslToRgb(
    hue,
    clamp(averageSaturation * 1.65 + 0.08, 0.34, 0.68),
    clamp(averageLightness + 0.18, 0.54, 0.68),
  );
  const secondary = hue > 155 && hue < 265 ? ROXY_HAIR_LIGHT : ROXY_HAIR;
  const theme = makeTheme(accent, secondary);
  cache.set(url, theme);
  return theme;
}

function makeTheme(accent: RGB, secondary: RGB): Theme {
  const accentHex = rgbToHex(accent);
  const secondaryHex = rgbToHex(secondary);
  return {
    accent,
    secondary,
    accentHex,
    accentRgb: accent.join(" "),
    secondaryHex,
    secondaryRgb: secondary.join(" "),
    onAccent: relativeLuminance(accent) > 0.18 ? "#07171d" : "#fffaf1",
  };
}

function rgbToHex(rgb: RGB): string {
  return `#${rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

function rgbToHsl(red: number, green: number, blue: number): [number, number, number] {
  const r = red / 255;
  const g = green / 255;
  const b = blue / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const lightness = (max + min) / 2;
  if (delta === 0) {
    return [0, 0, lightness];
  }
  const saturation = delta / (1 - Math.abs(2 * lightness - 1));
  let hue: number;
  if (max === r) {
    hue = ((g - b) / delta) % 6;
  } else if (max === g) {
    hue = (b - r) / delta + 2;
  } else {
    hue = (r - g) / delta + 4;
  }
  return [(hue * 60 + 360) % 360, saturation, lightness];
}

function hslToRgb(hue: number, saturation: number, lightness: number): RGB {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const x = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lightness - chroma / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) {
    [r, g] = [chroma, x];
  } else if (hue < 120) {
    [r, g] = [x, chroma];
  } else if (hue < 180) {
    [g, b] = [chroma, x];
  } else if (hue < 240) {
    [g, b] = [x, chroma];
  } else if (hue < 300) {
    [r, b] = [x, chroma];
  } else {
    [r, b] = [chroma, x];
  }
  return [
    Math.round((r + m) * 255),
    Math.round((g + m) * 255),
    Math.round((b + m) * 255),
  ];
}

function relativeLuminance([red, green, blue]: RGB): number {
  const channels = [red, green, blue].map((value) => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}
