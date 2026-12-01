import { describe, expect, it } from "vitest";
import { lyricIndexAtTime, parseLRC } from "./lrc";

describe("parseLRC", () => {
  it("parses centisecond timestamps and sorts lines", () => {
    const result = parseLRC("[00:12.50]Second\n[00:03.00]First");
    expect(result.synced).toBe(true);
    expect(result.lines.map((line) => [line.time, line.text])).toEqual([
      [3, "First"],
      [12.5, "Second"],
    ]);
  });

  it("applies a global offset", () => {
    const result = parseLRC("[offset:-500]\n[00:01.00]Line");
    expect(result.lines[0].time).toBe(0.5);
  });

  it("supports multiple tags on one line and millisecond fractions", () => {
    const result = parseLRC("[00:01.234][00:02.000]Repeat");
    expect(result.lines).toHaveLength(2);
    expect(result.lines[0].time).toBe(1.234);
    expect(result.lines[1].time).toBe(2);
  });

  it("keeps same-timestamp translation separate", () => {
    const result = parseLRC("[00:04.00]Hello\n[00:04.00]你好");
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0].text).toBe("Hello");
    expect(result.lines[0].translation).toBe("你好");
  });

  it("strips enhanced word timing", () => {
    const result = parseLRC("[00:01.00]<00:01.10>Hello <00:01.50>world");
    expect(result.lines[0].text).toBe("Hello world");
  });

  it("falls back to unsynced plain text", () => {
    const result = parseLRC("line one\nline two");
    expect(result.synced).toBe(false);
    expect(result.lines.map((line) => line.text)).toEqual(["line one", "line two"]);
  });
});

describe("lyricIndexAtTime", () => {
  const document = parseLRC("[00:01.00]One\n[00:03.00]Two\n[00:05.00]Three");

  it("finds the current line", () => {
    expect(lyricIndexAtTime(document.lines, 3.2)).toBe(1);
    expect(lyricIndexAtTime(document.lines, 9)).toBe(2);
    expect(lyricIndexAtTime(document.lines, 0.2)).toBe(-1);
    expect(lyricIndexAtTime(document.lines, 1.2)).toBe(0);
  });

  it("does not advance highlight before the timestamp", () => {
    expect(lyricIndexAtTime(document.lines, 2.999)).toBe(0);
    expect(lyricIndexAtTime(document.lines, 3)).toBe(1);
    expect(lyricIndexAtTime(document.lines, 0.999)).toBe(-1);
  });
});
