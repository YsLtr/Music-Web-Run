import { useEffect, useState } from "preact/hooks";
import { coverURL } from "../lib/api";
import { defaultTheme, extractTheme, type Theme } from "../lib/colors";
import type { Track } from "../types";

export function useTheme(track: Track | null): Theme {
  const [theme, setTheme] = useState<Theme>(defaultTheme);
  const currentURL = track?.hasCover ? coverURL(track, "thumb") : "";

  useEffect(() => {
    if (!currentURL) {
      setTheme(defaultTheme);
      return;
    }
    let active = true;
    extractTheme(currentURL)
      .then((nextTheme) => {
        if (active) {
          setTheme(nextTheme);
        }
      })
      .catch(() => {
        if (active) {
          setTheme(defaultTheme);
        }
      });
    return () => {
      active = false;
    };
  }, [currentURL]);

  return theme;
}
