import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

const doublePressWindow = 500;
const returnFallback = 350;
const sceneStorageKey = "tastytunes.android.tv-scene";
type ArtworkView = "normal" | "cover" | "returning";
type TvScene = "cover" | "library";

export function useTvArtworkView(television: boolean, available: boolean) {
  const [view, setView] = useState<ArtworkView>("normal");
  const [captionVisible, setCaptionVisible] = useState(true);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [scene, setScene] = useState<TvScene>(() => {
    const saved = television ? localStorage.getItem(sceneStorageKey) : null;
    return saved === "library" || saved === "turntable" ? "library" : "cover";
  });
  const frame = useRef<HTMLElement | null>(null);
  const selection = useRef<{ key: string; timer: number } | null>(null);
  const attachArtwork = useCallback((element: HTMLElement | null): void => {
    frame.current = element;
  }, []);
  const active = view !== "normal";
  const close = useCallback((): void => {
    setPickerOpen(false);
    setView("returning");
  }, []);
  const pickScene = (next: TvScene): void => {
    setScene(next);
    localStorage.setItem(sceneStorageKey, next);
    setPickerOpen(false);
  };
  const cancelSelection = useCallback((): boolean => {
    if (!selection.current) return false;
    window.clearTimeout(selection.current.timer);
    selection.current = null;
    return true;
  }, []);

  const select = (key: string, retry: () => void): void => {
    if (!available || active) return;
    const previous = selection.current;
    cancelSelection();
    if (previous?.key === key) {
      retry();
      return;
    }

    const timer = window.setTimeout(() => {
      selection.current = null;
      if (document.hidden) return;
      setCaptionVisible(true);
      setView("cover");
    }, doublePressWindow);
    selection.current = { key, timer };
  };

  useLayoutEffect(() => {
    if (!available) return;
    const onVisibility = (): void => {
      if (document.hidden) cancelSelection();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelSelection();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [available, cancelSelection]);

  useEffect(() => {
    if (view === "cover" && !available) close();
    if (view !== "returning") return;

    const artwork = frame.current;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const finish = (): void => setView("normal");
    const onTransitionEnd = (event: TransitionEvent): void => {
      if (event.target === artwork && event.propertyName === "transform") finish();
    };
    artwork?.addEventListener("transitionend", onTransitionEnd);
    const timer = window.setTimeout(finish, artwork && !reducedMotion ? returnFallback : 0);
    return () => {
      artwork?.removeEventListener("transitionend", onTransitionEnd);
      window.clearTimeout(timer);
    };
  }, [available, close, view]);

  useLayoutEffect(() => {
    const artwork = frame.current;
    const shell = artwork?.offsetParent;
    if (!active || !artwork || !(shell instanceof HTMLElement)) return;

    const center = (): void => {
      const x = (shell.clientWidth - artwork.offsetWidth) / 2 - artwork.offsetLeft;
      const y = (shell.clientHeight - artwork.offsetHeight) / 2 - artwork.offsetTop;
      artwork.style.setProperty("--tv-cover-x", `${x}px`);
      artwork.style.setProperty("--tv-cover-y", `${y}px`);
    };
    center();
    const observer = new ResizeObserver(center);
    observer.observe(shell);
    observer.observe(artwork);
    return () => observer.disconnect();
  }, [active]);

  return {
    view,
    active,
    attachArtwork,
    select,
    cancelSelection,
    close,
    captionVisible,
    setCaptionVisible,
    scene,
    pickScene,
    pickerOpen,
    setPickerOpen,
  };
}
