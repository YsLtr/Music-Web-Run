import type { LyricDocument, LyricLine } from "../types";

const TIMESTAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const WORD_TIMESTAMP = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g;
const OFFSET = /^\s*\[offset:\s*([+-]?\d+)\s*\]\s*$/i;
const METADATA = /^\s*\[(?:ar|ti|al|by|re|ve|length|offset):/i;

interface TimedEntry {
  time: number;
  text: string;
}

export function parseLRC(raw: string): LyricDocument {
  if (!raw.trim()) {
    return { lines: [], synced: false };
  }

  const normalized = raw.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  const timed: TimedEntry[] = [];
  const plain: string[] = [];
  let offsetMilliseconds = 0;

  for (const sourceLine of normalized.split("\n")) {
    const offsetMatch = OFFSET.exec(sourceLine);
    if (offsetMatch) {
      offsetMilliseconds = Number(offsetMatch[1]) || 0;
      continue;
    }
    if (METADATA.test(sourceLine)) {
      continue;
    }

    const stamps: number[] = [];
    TIMESTAMP.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = TIMESTAMP.exec(sourceLine)) !== null) {
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      const fraction = match[3] ?? "";
      const milliseconds = fraction ? Math.round(Number(fraction) * 10 ** (3 - fraction.length)) : 0;
      stamps.push((minutes * 60 + seconds) * 1000 + milliseconds);
    }

    const text = sourceLine
      .replace(TIMESTAMP, "")
      .replace(WORD_TIMESTAMP, "")
      .trim();
    if (!text) {
      continue;
    }

    if (stamps.length === 0) {
      plain.push(text);
      continue;
    }
    for (const stamp of stamps) {
      timed.push({ time: stamp, text });
    }
  }

  if (timed.length === 0) {
    return {
      lines: plain.map((text, index) => ({ id: `plain-${index}`, time: -1, text })),
      synced: false,
    };
  }

  timed.sort((left, right) => left.time - right.time);
  const grouped = new Map<number, string[]>();
  for (const entry of timed) {
    const adjusted = Math.max(0, entry.time + offsetMilliseconds);
    const bucket = grouped.get(adjusted);
    if (bucket) {
      if (!bucket.includes(entry.text)) {
        bucket.push(entry.text);
      }
    } else {
      grouped.set(adjusted, [entry.text]);
    }
  }

  const lines: LyricLine[] = [];
  let index = 0;
  for (const [time, texts] of grouped) {
    lines.push({
      id: `line-${index}`,
      time: time / 1000,
      text: texts[0],
      translation: texts.length > 1 ? texts.slice(1).join("\n") : undefined,
    });
    index += 1;
  }
  return { lines, synced: true };
}

export function activeLyricIndex(lines: LyricLine[], currentTime: number): number {
  if (lines.length === 0 || currentTime < 0 || lines[0].time < 0) {
    return -1;
  }
  if (currentTime + 0.02 < lines[0].time) {
    return -1;
  }
  let low = 0;
  let high = lines.length - 1;
  let result = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (lines[middle].time <= currentTime + 0.02) {
      result = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return result;
}
