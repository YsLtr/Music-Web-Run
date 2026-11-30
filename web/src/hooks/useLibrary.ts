import { useCallback, useEffect, useState } from "preact/hooks";
import { fetchLibrary } from "../lib/api";
import type { LibraryResponse } from "../types";

interface LibraryState {
  library: LibraryResponse | null;
  loading: boolean;
  error: string | null;
}

export function useLibrary() {
  const [reloadToken, setReloadToken] = useState(0);
  const [state, setState] = useState<LibraryState>({
    library: null,
    loading: true,
    error: null,
  });

  useEffect(() => {
    const controller = new AbortController();
    setState((current) => ({ ...current, loading: true, error: null }));
    fetchLibrary(controller.signal)
      .then((library) => {
        setState({ library, loading: false, error: null });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        setState((current) => ({
          library: current.library,
          loading: false,
          error: error instanceof Error ? error.message : "音乐列表加载失败",
        }));
      });
    return () => controller.abort();
  }, [reloadToken]);

  const reload = useCallback(() => {
    setReloadToken((value) => value + 1);
  }, []);

  return { ...state, reload };
}
