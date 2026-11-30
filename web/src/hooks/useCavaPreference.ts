import { useCallback, useState } from "preact/hooks";

const STORAGE_KEY = "roxy:cava-enabled";

export function useCavaPreference() {
  const [enabled, setEnabledState] = useState(() => {
    try {
      return window.localStorage.getItem(STORAGE_KEY) !== "off";
    } catch {
      return true;
    }
  });

  const setEnabled = useCallback((value: boolean | ((current: boolean) => boolean)) => {
    setEnabledState((current) => {
      const next = typeof value === "function" ? value(current) : value;
      try {
        window.localStorage.setItem(STORAGE_KEY, next ? "on" : "off");
      } catch {}
      return next;
    });
  }, []);

  return [enabled, setEnabled] as const;
}
