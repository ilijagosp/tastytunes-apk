import { useLayoutEffect, useRef } from "react";

const controls = 'button:not(:disabled), input:not(:disabled), [tabindex="0"]';
const listPage = ".mobile-list-page";
const listRow = ".mobile-usb-row, .mobile-preset-row, .mobile-queue-row";
const tabButton = ".mobile-nav button";

type Direction = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

function focus(control: HTMLElement): void {
  control.focus({ preventScroll: true });
  const row = control.closest(listRow);
  (row ?? control).scrollIntoView({ block: "nearest", inline: "nearest" });
}

function listRows(available: HTMLElement[]): HTMLElement[][] {
  const groups = new Map<Element, HTMLElement[]>();
  for (const control of available) {
    const row = control.closest(listRow);
    if (!row) continue;
    const group = groups.get(row);
    if (group) group.push(control);
    else groups.set(row, [control]);
  }
  return [...groups.values()];
}

function moveInList(
  current: HTMLElement,
  available: HTMLElement[],
  direction: Direction,
  restore: () => HTMLElement | undefined,
): HTMLElement | undefined {
  const tabs = available.filter((element) => element.matches(tabButton));
  const tabIndex = tabs.indexOf(current);
  if (tabIndex >= 0) {
    if (direction === "ArrowLeft") return tabs[tabIndex - 1];
    if (direction === "ArrowRight") return tabs[tabIndex + 1];
    return direction === "ArrowUp" ? restore() : undefined;
  }

  const heading = available.filter((element) => element.closest(".mobile-list-heading"));
  const playAlbum = available.find((element) => element.matches(".mobile-play-album"));
  const groups = listRows(available);
  if (playAlbum) groups.unshift([playAlbum]);
  if (heading.length > 0) groups.unshift(heading);

  const rowIndex = groups.findIndex((group) => group.includes(current));
  if (rowIndex < 0) {
    if (direction === "ArrowDown")
      return groups[0]?.[0] ?? tabs.find((tab) => tab.matches(".active"));
    return move(
      current,
      available.filter((element) => !element.closest(listPage) && !element.matches(tabButton)),
      direction,
    );
  }

  const row = groups[rowIndex];
  const column = row.indexOf(current);
  if (direction === "ArrowLeft") return row[column - 1];
  if (direction === "ArrowRight") return row[column + 1];
  if (direction === "ArrowUp") {
    return (
      groups[rowIndex - 1]?.[0] ??
      available.find((element) => element.matches(".mobile-header button"))
    );
  }
  return groups[rowIndex + 1]?.[0] ?? tabs.find((tab) => tab.matches(".active"));
}

export function focusActiveTvTab(root: HTMLElement | null): boolean {
  const tab = root?.querySelector<HTMLElement>(`${tabButton}.active`);
  if (!tab || tab === tab.ownerDocument.activeElement) return false;
  focus(tab);
  return true;
}

function move(
  current: HTMLElement,
  candidates: HTMLElement[],
  direction: Direction,
): HTMLElement | undefined {
  const from = current.getBoundingClientRect();
  const vertical = direction === "ArrowUp" || direction === "ArrowDown";
  const sign = direction === "ArrowUp" || direction === "ArrowLeft" ? -1 : 1;
  const x = from.left + from.width / 2;
  const y = from.top + from.height / 2;
  let closest: HTMLElement | undefined;
  let bestScore = Infinity;

  for (const candidate of candidates) {
    if (candidate === current) continue;
    const rect = candidate.getBoundingClientRect();
    const dx = rect.left + rect.width / 2 - x;
    const dy = rect.top + rect.height / 2 - y;
    const distance = (vertical ? dy : dx) * sign;
    if (distance < 1) continue;
    const across = Math.abs(vertical ? dx : dy);
    const inLine = vertical ? x >= rect.left && x <= rect.right : y >= rect.top && y <= rect.bottom;
    const score = distance + across * (inLine ? 0.25 : 2);
    if (score < bestScore) {
      bestScore = score;
      closest = candidate;
    }
  }
  return closest;
}

export function useTvNavigation(
  television: boolean,
  view: string,
  panelSelector: string | null,
  ready: boolean,
  listView: boolean,
  setArtworkCaptionVisible?: (visible: boolean) => void,
) {
  const shell = useRef<HTMLElement>(null);
  const remembered = useRef(new Map<string, string>());

  useLayoutEffect(() => {
    const root = shell.current;
    if (!television || !root) return;

    const scope = (): HTMLElement =>
      (panelSelector && root.querySelector<HTMLElement>(panelSelector)) || root;
    const candidates = (): HTMLElement[] =>
      Array.from(scope().querySelectorAll<HTMLElement>(controls)).filter(
        (element) => element.getClientRects().length > 0,
      );
    const start = (available: HTMLElement[]): HTMLElement | undefined => {
      const defaultControl = available.find((element) => element.hasAttribute("data-tv-start"));
      if (scope() !== root) return defaultControl ?? available[0];

      const previous = remembered.current.get(view);
      const saved = previous && available.find((element) => element.dataset.tvFocus === previous);
      if (saved) return saved;
      if (defaultControl) return defaultControl;
      if (listView) {
        return (
          listRows(available)[0]?.[0] ??
          available.find((element) => element.closest(listPage)) ??
          available.find((element) => element.matches(`${tabButton}.active`))
        );
      }
      return available[0];
    };

    const remember = (event: FocusEvent): void => {
      if (panelSelector || !ready || !(event.target instanceof HTMLElement)) return;
      const key = event.target.dataset.tvFocus;
      if (key) remembered.current.set(view, key);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing) return;
      const { key } = event;
      if (key === "Escape" || key === "GoBack" || key === "BrowserBack") {
        event.preventDefault();
        if (!event.repeat) document.dispatchEvent(new Event("backbutton"));
        return;
      }
      if (setArtworkCaptionVisible && (key === "ArrowUp" || key === "ArrowDown")) {
        event.preventDefault();
        setArtworkCaptionVisible(key === "ArrowUp");
        return;
      }
      const arrow =
        key === "ArrowUp" || key === "ArrowDown" || key === "ArrowLeft" || key === "ArrowRight";
      if (!arrow && key !== "Enter") return;

      const available = candidates();
      const active = available.find((element) => element === document.activeElement);
      if (key === "Enter") {
        if (active instanceof HTMLInputElement) return;
        event.preventDefault();
        if (event.repeat) return;
        if (active) {
          if (ready || !active.closest(listPage)) active.click();
        } else {
          const target = start(available);
          if (target) focus(target);
        }
        return;
      }

      if (active instanceof HTMLPreElement && (key === "ArrowUp" || key === "ArrowDown")) {
        const next = key === "ArrowUp" ? active.scrollTop - 48 : active.scrollTop + 48;
        const offset = Math.max(0, Math.min(next, active.scrollHeight - active.clientHeight));
        if (offset !== active.scrollTop) {
          event.preventDefault();
          active.scrollTop = offset;
          return;
        }
      }
      event.preventDefault();
      if (!ready && active?.closest(listPage)) return;
      let target: HTMLElement | undefined;
      if (!active) target = start(available);
      else if (scope().getAttribute("role") === "menu") {
        const index = available.indexOf(active);
        if (key === "ArrowUp") target = available[index - 1];
        if (key === "ArrowDown") target = available[index + 1];
      } else if (listView && !panelSelector) {
        target = moveInList(active, available, key, () => start(available));
      } else target = move(active, available, key);
      if (target) focus(target);
    };

    root.addEventListener("focusin", remember);
    document.addEventListener("keydown", onKeyDown);

    // USB restores its scroll offset on the second frame. Focus the saved row afterward.
    let secondFrame = 0;
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        if (!ready) return;
        const available = candidates();
        if (panelSelector && available.some((element) => element === document.activeElement)) {
          return;
        }
        const target = start(available);
        if (target) focus(target);
      });
    });
    return () => {
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
      root.removeEventListener("focusin", remember);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [television, view, panelSelector, ready, listView, setArtworkCaptionVisible]);

  return shell;
}
