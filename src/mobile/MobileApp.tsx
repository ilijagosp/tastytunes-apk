import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowDown,
  ArrowUp,
  AudioLines,
  Disc3,
  FolderOpen,
  Library,
  Link2,
  LoaderCircle,
  MoreVertical,
  Pause,
  Pencil,
  Play,
  Radio,
  RefreshCw,
  Search,
  Settings2,
  SkipBack,
  SkipForward,
  Star,
  Trash2,
  Disc3 as VinylIcon,
} from "lucide-react";
import type { MediaNode } from "@shared/model";
import { axnDiscovery, type DiscoveredStreamer } from "./discovery";
import {
  axnMedia,
  diagnosticPlayerState,
  recordDiagnostic,
  type OnlineArtworkSource,
} from "./media";
import {
  playbackKind,
  requestPlayback,
  type PlaybackIntent,
  type PlaybackSnapshot,
} from "./playback";
import {
  deletePreset,
  isRadioPreset,
  loadPresets,
  movePreset,
  parsePresets,
  renamePreset,
  type DevicePreset,
} from "./presets";
import { browseUsb, findUsbLibrary, playUsbAlbum, playUsbTrack, type UsbLibrary } from "./usb";
import { useTvArtworkView } from "./tvArtworkView";
import { focusActiveTvTab, useTvNavigation } from "./tvNavigation";

const TvLibrary = lazy(() => import("./TvLibrary"));

type Page = "now-playing" | "queue" | "presets" | "usb";
type Frame = { path?: string; params?: { data?: unknown; [key: string]: unknown } };
type PlayState = {
  state?: string | null;
  position?: number | null;
  metadata?: {
    title?: string | null;
    artist?: string | null;
    album?: string | null;
    art_url?: string | null;
    artwork_url?: string | null;
    image_url?: string | null;
    radio_id?: number | null;
    class?: string | null;
    station?: string | null;
    source?: string | null;
    playback_source?: string | null;
    codec?: string | null;
    sample_format?: string | null;
    encoding?: string | null;
    sample_rate?: number | null;
    bit_depth?: number | null;
    bitrate?: number | null;
    duration?: number | null;
    lossless?: boolean | null;
    mqa?: string | null;
  } | null;
};
type NowPlaying = {
  source?: { id?: string | null; name?: string | null } | null;
  controls?: string[] | null;
  display?: {
    line1?: string | null;
    line2?: string | null;
    line3?: string | null;
    art_url?: string | null;
    progress?: { position?: number | null; duration?: number | null } | null;
  } | null;
};

type LivePlayer = { playState?: PlayState; nowPlaying?: NowPlaying; power?: string };

function playbackSnapshot(player: LivePlayer): PlaybackSnapshot {
  const { playState, nowPlaying, power } = player;
  const metadata = playState?.metadata;
  return {
    state: playState?.state,
    power,
    controls: nowPlaying?.controls,
    kind: playbackKind(
      nowPlaying?.source?.id,
      nowPlaying?.source?.name,
      metadata?.class,
      metadata?.source,
      metadata?.playback_source,
      metadata?.station || metadata?.radio_id != null ? "radio" : undefined,
    ),
  };
}

type QueueSnapshot = {
  play_id?: number | null;
  total?: number | null;
  items?: Array<{
    id?: number | null;
    position?: number | null;
    metadata?: {
      name?: string | null;
      title?: string | null;
      artist?: string | null;
      album?: string | null;
      art_url?: string | null;
      source?: string | null;
    } | null;
  }> | null;
};
type OnlineArtwork = {
  key: string;
  url: string;
  artist: string;
  title: string;
  album: string;
  source?: OnlineArtworkSource;
  dataUrl?: string;
  refreshVersion?: number;
};
type UsbPathPart = { id: string; name: string };
type UsbFavorite = { id: string; name: string; path: UsbPathPart[] };

function presetContentSignature(preset: DevicePreset): string {
  return JSON.stringify(
    Object.entries(preset as unknown as Record<string, unknown>)
      .filter(([key]) => key !== "id" && key !== "state" && key !== "is_playing")
      .sort(([left], [right]) => left.localeCompare(right)),
  );
}

function samePresetContents(left: DevicePreset[], right: DevicePreset[]): boolean {
  const signature = (rows: DevicePreset[]): string[] =>
    rows.map(presetContentSignature).sort((a, b) => a.localeCompare(b));
  return JSON.stringify(signature(left)) === JSON.stringify(signature(right));
}

function samePresetOrder(left: DevicePreset[], right: DevicePreset[]): boolean {
  return (
    left.length === right.length &&
    left.every(
      (preset, index) =>
        preset.id === right[index]?.id &&
        presetContentSignature(preset) === presetContentSignature(right[index]),
    )
  );
}

const STORAGE_KEY = "tastytunes.android.device-ip";
const USB_FAVORITES_STORAGE_KEY = "tastytunes.android.usb-favorites";
const SUBSCRIPTIONS = [
  "/system/power",
  "/zone/now_playing",
  "/zone/play_state",
  "/zone/play_state/position",
  "/presets/list",
  "/system/info",
  "/queue/info",
];
const cleanHost = (value: string): string =>
  value
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/$/, "");
const usbFavoritesStorageKey = (host: string): string =>
  `${USB_FAVORITES_STORAGE_KEY}:${encodeURIComponent(cleanHost(host))}`;
function readUsbFavorites(host: string): UsbFavorite[] {
  if (!host) return [];
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(usbFavoritesStorageKey(host)) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item: unknown): item is UsbFavorite => {
      if (typeof item !== "object" || item === null) return false;
      const favorite = item as Record<string, unknown>;
      if (typeof favorite.id !== "string" || typeof favorite.name !== "string") return false;
      const path = favorite.path;
      return (
        Array.isArray(path) &&
        path.every((part: unknown) => {
          if (typeof part !== "object" || part === null) return false;
          const pathPart = part as Record<string, unknown>;
          return typeof pathPart.id === "string" && typeof pathPart.name === "string";
        })
      );
    });
  } catch {
    return [];
  }
}
const absoluteArtworkUrl = (candidate: string, host: string): string => {
  try {
    return new URL(candidate, `http://${host || "localhost"}/`).toString();
  } catch {
    return candidate;
  }
};

const artworkCache = new Map<string, string>();
const MAX_CACHED_ARTWORK = 8;

function splitArtistAndTitle(value: string | null | undefined): [string, string] | null {
  if (!value) return null;
  const normalized = value.replace(/\u00a0/g, " ").trim();
  const match = normalized.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  return match ? [match[1].trim(), match[2].trim()] : null;
}

function formatPlaybackTime(value: number): string {
  const seconds = Math.max(0, Math.floor(value));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
    : `${minutes}:${String(remainder).padStart(2, "0")}`;
}

function ArtworkImage({
  url,
  fallbackUrl,
  className,
  alt = "",
  fallback,
  serviceDataUrl,
  diagnosticSource,
  diagnosticFallbackSource,
  refreshVersion = 0,
  onArtworkChange,
}: {
  url: string | null | undefined;
  fallbackUrl?: string | null;
  className: string;
  alt?: string;
  fallback: React.ReactNode;
  serviceDataUrl?: string;
  diagnosticSource?: OnlineArtworkSource | "station-logo" | "streamer-art" | "vinyl";
  diagnosticFallbackSource?: OnlineArtworkSource | "station-logo" | "streamer-art";
  refreshVersion?: number;
  onArtworkChange?: (dataUrl: string | null) => void;
}): React.JSX.Element {
  const [loadedArtwork, setLoadedArtwork] = useState<{ url: string; dataUrl: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [useFallback, setUseFallback] = useState(false);
  const hasFallback = !!fallbackUrl && fallbackUrl !== url;
  const activeUrl = useFallback && hasFallback ? fallbackUrl : url;
  useEffect(() => {
    setUseFallback(false);
    setFailed(false);
    setLoadedArtwork(null);
  }, [url, fallbackUrl]);
  useEffect(() => {
    let live = true;
    const started = performance.now();
    const source = useFallback ? diagnosticFallbackSource : diagnosticSource;
    const noteArtwork = (result: "shown" | "cached" | "loaded" | "failed"): void => {
      if (source)
        recordDiagnostic(
          "artwork",
          `${source} / ${result}`,
          Math.round(performance.now() - started),
        );
    };
    setFailed(false);
    setLoadedArtwork(null);
    if (!activeUrl) {
      if (source === "vinyl") noteArtwork("shown");
      return () => {
        live = false;
      };
    }
    if (serviceDataUrl && activeUrl === url) {
      setLoadedArtwork({ url: activeUrl, dataUrl: serviceDataUrl });
      if (source) recordDiagnostic("artwork", "background-cache / cached", 0);
      return () => {
        live = false;
      };
    }
    const absolute = (() => {
      try {
        return new URL(activeUrl, window.location.href).toString();
      } catch {
        return activeUrl;
      }
    })();
    if (refreshVersion > 0) artworkCache.delete(absolute);
    const cached = artworkCache.get(absolute);
    if (cached) {
      artworkCache.delete(absolute);
      artworkCache.set(absolute, cached);
      setLoadedArtwork({ url: activeUrl, dataUrl: cached });
      noteArtwork("cached");
      return () => {
        live = false;
      };
    }
    void axnMedia
      .loadArtwork({ url: absolute })
      .then(({ dataUrl: result }) => {
        if (!live) return;
        if (!result) {
          noteArtwork("failed");
          setFailed(true);
        } else {
          artworkCache.delete(absolute);
          artworkCache.set(absolute, result);
          while (artworkCache.size > MAX_CACHED_ARTWORK)
            artworkCache.delete(artworkCache.keys().next().value as string);
          setLoadedArtwork({ url: activeUrl, dataUrl: result });
          noteArtwork("loaded");
        }
      })
      .catch(() => {
        if (!live) return;
        noteArtwork("failed");
        if (!useFallback && hasFallback) setUseFallback(true);
        else setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [
    activeUrl,
    useFallback,
    hasFallback,
    refreshVersion,
    serviceDataUrl,
    url,
    diagnosticSource,
    diagnosticFallbackSource,
  ]);
  const image =
    activeUrl && !failed && loadedArtwork?.url === activeUrl ? loadedArtwork.dataUrl : null;
  useLayoutEffect(() => {
    if (!onArtworkChange) return;
    onArtworkChange(image);
    return () => onArtworkChange(null);
  }, [image, onArtworkChange]);
  if (!image) return <>{fallback}</>;
  return <img className={className} src={image} alt={alt} draggable={false} />;
}

function ScrollingLine({
  children,
  className = "",
}: {
  children: string;
  className?: string;
}): React.JSX.Element {
  const container = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const [distance, setDistance] = useState(0);
  useEffect(() => {
    const measure = (): void => {
      if (!container.current || !text.current) return;
      setDistance(Math.max(0, text.current.scrollWidth - container.current.clientWidth));
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (container.current) observer.observe(container.current);
    if (text.current) observer.observe(text.current);
    return () => observer.disconnect();
  }, [children]);
  return (
    <div ref={container} className={`mobile-ticker ${className}`}>
      <span
        ref={text}
        className={distance > 1 ? "is-scrolling" : ""}
        style={{ "--ticker-distance": `-${distance}px` } as React.CSSProperties}
      >
        {children}
      </span>
    </div>
  );
}

export function MobileApp({ television = false }: { television?: boolean }): React.JSX.Element {
  const [ip, setIp] = useState(() => localStorage.getItem(STORAGE_KEY) ?? "");
  const [draftIp, setDraftIp] = useState(ip);
  const [deviceName, setDeviceName] = useState("");
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [diagnostics, setDiagnostics] = useState<string | null>(null);
  const [diagnosticsBusy, setDiagnosticsBusy] = useState(false);
  const [diagnosticsMessage, setDiagnosticsMessage] = useState("");
  const diagnosticsDialog = useRef<HTMLDialogElement>(null);
  const [page, setPage] = useState<Page>("now-playing");
  const [playState, setPlayState] = useState<PlayState | null>(null);
  const [nowPlaying, setNowPlaying] = useState<NowPlaying | null>(null);
  const [playerResyncing, setPlayerResyncing] = useState(false);
  const [playbackPending, setPlaybackPending] = useState<PlaybackIntent | null>(null);
  const [playbackFailed, setPlaybackFailed] = useState(false);
  const [queue, setQueue] = useState<QueueSnapshot | null>(null);
  const [onlineArtwork, setOnlineArtwork] = useState<OnlineArtwork | null>(null);
  const [artworkResumeSerial, setArtworkResumeSerial] = useState(0);
  const [error, setError] = useState("");
  const [scanning, setScanning] = useState(false);
  const [foundDevices, setFoundDevices] = useState<DiscoveredStreamer[]>([]);
  const [discoveryMessage, setDiscoveryMessage] = useState("");
  const [presets, setPresets] = useState<DevicePreset[]>([]);
  const [presetError, setPresetError] = useState("");
  const [presetBusyId, setPresetBusyId] = useState<number | null>(null);
  const [deletePresetTarget, setDeletePresetTarget] = useState<DevicePreset | null>(null);
  const [presetMenuId, setPresetMenuId] = useState<number | null>(null);
  const [renamePresetTarget, setRenamePresetTarget] = useState<DevicePreset | null>(null);
  const [renamePresetDraft, setRenamePresetDraft] = useState("");
  const [usbLibrary, setUsbLibrary] = useState<UsbLibrary | null>(null);
  const [usbNodes, setUsbNodes] = useState<MediaNode[]>([]);
  const [usbPath, setUsbPath] = useState<UsbPathPart[]>([]);
  const [usbFavorites, setUsbFavorites] = useState<UsbFavorite[]>(() => readUsbFavorites(ip));
  const [usbFavoritesOwner, setUsbFavoritesOwner] = useState(ip);
  const [usbFavoriteAvailability, setUsbFavoriteAvailability] = useState<
    Record<string, boolean | null>
  >({});
  const [usbLoading, setUsbLoading] = useState(false);
  const [usbError, setUsbError] = useState("");
  const [playingUsbId, setPlayingUsbId] = useState<string | null>(null);
  const [usbPlaybackActive, setUsbPlaybackActive] = useState(false);
  const [artworkRetry, setArtworkRetry] = useState(0);
  const [artworkRetryPendingKey, setArtworkRetryPendingKey] = useState("");
  const [tvArtworkImage, setTvArtworkImage] = useState<string | null>(null);
  const [swipeFeedback, setSwipeFeedback] = useState<{
    direction: "next" | "previous";
    serial: number;
  } | null>(null);
  const folderArtwork = useRef(new Map<string, string>());
  const priorPage = useRef<Page>("now-playing");
  const currentPage = useRef<Page>(page);
  const socket = useRef<WebSocket | null>(null);
  const livePlayer = useRef<LivePlayer>({});
  const playbackRequestInFlight = useRef(false);
  const retry = useRef<number | undefined>(undefined);
  const playerResyncingRef = useRef(false);
  const playerSnapshotSeen = useRef({ playState: false, nowPlaying: false });
  const playerResyncTimeout = useRef<number | undefined>(undefined);
  const playerResyncStarted = useRef(0);
  const presetActionInFlight = useRef(false);
  const presetRefreshSequence = useRef(0);

  const refreshPresetList = useCallback(
    async (host: string, duringAction = false): Promise<DevicePreset[]> => {
      if (presetActionInFlight.current && !duringAction) return [];
      const sequence = ++presetRefreshSequence.current;
      const items = await loadPresets(host);
      if (sequence === presetRefreshSequence.current) setPresets(items);
      return items;
    },
    [],
  );

  useEffect(() => {
    const refreshArtworkFromService = (): void => {
      if (document.visibilityState === "visible") setArtworkResumeSerial((current) => current + 1);
    };
    document.addEventListener("visibilitychange", refreshArtworkFromService);
    return () => document.removeEventListener("visibilitychange", refreshArtworkFromService);
  }, []);
  const attempt = useRef(0);
  const intentionalClose = useRef(false);
  const touchStartX = useRef<number | null>(null);
  const touchStartY = useRef<number | null>(null);
  const lastArtworkTap = useRef<number>(0);
  const usbList = useRef<HTMLElement | null>(null);
  const usbScrollPositions = useRef(new Map<string, number>());
  const usbNavigationPending = useRef(false);
  const usbRestoreTarget = useRef<string | null>(null);
  const tvUsbShortcutPath = useRef<string | null>(null);
  const usbFavoriteResolutionRequest = useRef(0);
  const presetUpdate = async (preset: DevicePreset, action: "up" | "down" | "delete") => {
    if (!ip || preset.id == null || presetActionInFlight.current) return;
    presetActionInFlight.current = true;
    presetRefreshSequence.current += 1;
    setPresetBusyId(preset.id);
    setPresetError("");
    try {
      const latest = await refreshPresetList(ip, true);
      const latestTarget = latest.find((item) => item.id === preset.id);
      if (
        !latestTarget ||
        presetContentSignature(latestTarget) !== presetContentSignature(preset)
      ) {
        setDeletePresetTarget(null);
        setPresetMenuId(null);
        setPresetError("The preset changed. Review the refreshed list before trying again.");
        return;
      }
      if (action === "delete") {
        setDeletePresetTarget(null);
        await deletePreset(ip, preset.id);
        const afterDelete = await refreshPresetList(ip, true);
        const expected = latest.filter((item) => item.id !== preset.id);
        if (!samePresetContents(expected, afterDelete)) {
          setPresetError(
            "The streamer returned an unexpected preset list after deletion. Review it before making more changes.",
          );
        }
      } else {
        if (!samePresetOrder(presets, latest)) {
          setPresetMenuId(null);
          setPresetError("The preset order changed. Review the refreshed list before moving one.");
          return;
        }
        const index = latest.findIndex((item) => item.id === preset.id);
        const target = latest[index + (action === "up" ? -1 : 1)];
        if (target?.id == null) return;
        await movePreset(ip, preset.id, target.id);
        const afterMove = await refreshPresetList(ip, true);
        if (!samePresetContents(latest, afterMove)) {
          setPresetError(
            "The streamer returned an unexpected preset list after moving. Review it before making more changes.",
          );
        }
      }
      setPresetMenuId(null);
    } catch {
      setDeletePresetTarget(null);
      setPresetError(
        "The result couldn’t be confirmed. Refresh the list and review it before retrying.",
      );
      try {
        await refreshPresetList(ip, true);
      } catch {
        // Keep the explicit warning if the follow-up read also fails.
      }
    } finally {
      presetActionInFlight.current = false;
      setPresetBusyId(null);
    }
  };
  const savePresetName = async (): Promise<void> => {
    if (
      !ip ||
      renamePresetTarget?.id == null ||
      !renamePresetDraft.trim() ||
      presetActionInFlight.current
    )
      return;
    presetActionInFlight.current = true;
    presetRefreshSequence.current += 1;
    setPresetBusyId(renamePresetTarget.id);
    setPresetError("");
    try {
      await renamePreset(ip, renamePresetTarget.id, renamePresetDraft.trim());
      await refreshPresetList(ip, true);
      setRenamePresetTarget(null);
      setPresetMenuId(null);
    } catch {
      setPresetError(
        "The result couldn’t be confirmed. Refresh the list and review it before retrying.",
      );
    } finally {
      presetActionInFlight.current = false;
      setPresetBusyId(null);
    }
  };
  const swipeTimer = useRef<number | undefined>(undefined);
  const scanInFlight = useRef(false);

  const currentUsbPathKey = usbPath.map((part) => part.id).join("/");
  const beginUsbNavigation = useCallback(
    (targetPathKey: string): void => {
      if (usbList.current)
        usbScrollPositions.current.set(currentUsbPathKey, usbList.current.scrollTop);
      usbNavigationPending.current = true;
      usbRestoreTarget.current = targetPathKey;
    },
    [currentUsbPathKey],
  );
  useEffect(() => {
    setUsbFavorites(readUsbFavorites(ip));
    setUsbFavoritesOwner(ip);
  }, [ip]);
  useEffect(() => {
    if (usbFavoritesOwner !== ip || !ip) return;
    localStorage.setItem(usbFavoritesStorageKey(ip), JSON.stringify(usbFavorites));
  }, [ip, usbFavorites, usbFavoritesOwner]);

  useLayoutEffect(() => {
    if (page !== "usb" || !usbList.current) return;
    if (usbNavigationPending.current && (usbLoading || usbRestoreTarget.current === null)) return;
    const list = usbList.current;
    const target = usbRestoreTarget.current;
    if (target !== null && target !== currentUsbPathKey) return;
    const offset = usbScrollPositions.current.get(currentUsbPathKey) ?? 0;
    let secondFrame = 0;
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        if (usbList.current !== list) return;
        list.scrollTop = offset;
        usbScrollPositions.current.set(currentUsbPathKey, list.scrollTop);
        if (target === currentUsbPathKey) {
          usbRestoreTarget.current = null;
          usbNavigationPending.current = false;
        }
      });
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      if (secondFrame) window.cancelAnimationFrame(secondFrame);
    };
  }, [page, currentUsbPathKey, usbNodes, usbLoading]);

  useEffect(() => {
    if (currentPage.current !== page) {
      priorPage.current = currentPage.current;
      currentPage.current = page;
    }
  }, [page]);

  useEffect(() => {
    if (!deletePresetTarget) return;
    const current = presets.find((item) => item.id === deletePresetTarget.id);
    if (
      !current ||
      presetContentSignature(current) !== presetContentSignature(deletePresetTarget)
    ) {
      setDeletePresetTarget(null);
      setPresetMenuId(null);
      setPresetError("The preset changed, so its delete confirmation was cancelled.");
    }
  }, [deletePresetTarget, presets]);

  const open = useCallback((host: string) => {
    if (!host) return;
    if (retry.current) window.clearTimeout(retry.current);
    const previous = socket.current;
    socket.current = null;
    previous?.close();
    livePlayer.current = {};
    intentionalClose.current = false;
    setConnecting(true);
    setError("");
    recordDiagnostic("connection", attempt.current > 0 ? "reconnecting" : "connecting");
    try {
      const ws = new WebSocket(`ws://${host}:80/smoip`);
      socket.current = ws;
      ws.onopen = () => {
        if (socket.current !== ws) return;
        attempt.current = 0;
        setConnected(true);
        setConnecting(false);
        recordDiagnostic("connection", "connected");
        for (const path of SUBSCRIPTIONS) ws.send(JSON.stringify({ path, params: { update: 1 } }));
        ws.send(JSON.stringify({ path: "/queue/list" }));
        void axnMedia.connect({ host }).catch(() => undefined);
      };
      ws.onmessage = (event) => {
        if (socket.current !== ws) return;
        try {
          const frame = JSON.parse(String(event.data)) as Frame;
          if (!frame.path) return;
          const data = frame.params?.data;
          if (frame.path === "/zone/play_state" && data && typeof data === "object") {
            livePlayer.current.playState = data;
            if (livePlayer.current.nowPlaying) {
              const snapshot = playbackSnapshot(livePlayer.current);
              recordDiagnostic(
                "playback",
                `${snapshot.kind} / ${diagnosticPlayerState(snapshot.state)}`,
              );
            }
            setPlayState(data);
            if (playerResyncingRef.current) playerSnapshotSeen.current.playState = true;
          }
          if (frame.path === "/zone/now_playing" && data && typeof data === "object") {
            livePlayer.current.nowPlaying = data;
            if (livePlayer.current.playState) {
              const snapshot = playbackSnapshot(livePlayer.current);
              recordDiagnostic(
                "playback",
                `${snapshot.kind} / ${diagnosticPlayerState(snapshot.state)}`,
              );
            }
            setNowPlaying(data);
            if (playerResyncingRef.current) playerSnapshotSeen.current.nowPlaying = true;
          }
          if (
            playerResyncingRef.current &&
            playerSnapshotSeen.current.playState &&
            playerSnapshotSeen.current.nowPlaying
          ) {
            playerResyncingRef.current = false;
            if (playerResyncTimeout.current) window.clearTimeout(playerResyncTimeout.current);
            playerResyncTimeout.current = undefined;
            setPlayerResyncing(false);
            recordDiagnostic(
              "resync",
              "complete",
              Math.round(performance.now() - playerResyncStarted.current),
            );
          }
          if (frame.path === "/queue/list" && data && typeof data === "object") setQueue(data);
          if (frame.path === "/queue/info") ws.send(JSON.stringify({ path: "/queue/list" }));
          if (frame.path === "/presets/list") {
            const items = parsePresets(data);
            if (items && !presetActionInFlight.current) {
              setPresets(items.filter((preset) => preset && preset.id != null));
              setPresetError("");
            }
          }
          if (frame.path === "/system/info" && data && typeof data === "object") {
            const info = data as {
              model?: string | null;
              name?: string | null;
              firmware_version?: unknown;
              versions?: unknown;
            };
            setDeviceName(info.model || info.name || "Cambridge Audio streamer");
            void axnMedia
              .noteStreamerFirmware({
                firmware_version: info.firmware_version,
                versions: info.versions,
              })
              .catch(() => undefined);
          }
          if (frame.path === "/system/power" && data && typeof data === "object") {
            const { power } = data as { power?: unknown };
            if (typeof power === "string") livePlayer.current.power = power;
          }
          if (frame.path === "/zone/play_state/position" && data && typeof data === "object") {
            setPlayState((current) => (current ? { ...current, ...data } : current));
          }
        } catch {
          // Ignore malformed unsolicited data; the device will publish fresh state.
        }
      };
      ws.onerror = () => {
        if (socket.current === ws)
          setError("Can’t reach the streamer. Check its IP and Wi-Fi connection.");
      };
      ws.onclose = () => {
        if (socket.current !== ws) return;
        recordDiagnostic("connection", "disconnected");
        setConnected(false);
        setConnecting(false);
        if (socket.current === ws && !intentionalClose.current) {
          const delay = Math.min(500 * 2 ** Math.min(attempt.current++, 6), 8000);
          retry.current = window.setTimeout(() => open(host), delay);
        }
      };
    } catch {
      recordDiagnostic("connection", "error");
      setConnecting(false);
      setError("Couldn’t open a connection to the streamer.");
    }
  }, []);

  const scanNetwork = useCallback(async (autoConnect: boolean) => {
    if (scanInFlight.current) return;
    scanInFlight.current = true;
    setScanning(true);
    setDiscoveryMessage("Searching your network for Cambridge Audio streamers…");
    setError("");
    try {
      const result = await axnDiscovery.discover();
      const devices = [
        ...new Map((result.devices ?? []).map((device) => [device.host, device])).values(),
      ];
      setFoundDevices(devices);
      if (devices.length === 1 && autoConnect) {
        const device = devices[0];
        setDeviceName(device.name || device.model || "Cambridge Audio streamer");
        setDraftIp(device.host);
        localStorage.setItem(STORAGE_KEY, device.host);
        setIp(device.host);
        setShowSettings(false);
        setDiscoveryMessage("");
      } else if (devices.length > 1) {
        setDiscoveryMessage("Choose your streamer.");
        setShowSettings(true);
      } else if (devices.length === 0 && (!autoConnect || !localStorage.getItem(STORAGE_KEY))) {
        setDiscoveryMessage("No streamer found automatically. You can enter its IP below.");
        setShowSettings(true);
      }
    } catch {
      setFoundDevices([]);
      setDiscoveryMessage("Automatic search didn’t find the streamer. Enter its IP to connect.");
      setShowSettings(true);
    } finally {
      setScanning(false);
      scanInFlight.current = false;
    }
  }, []);

  useEffect(() => {
    if (ip) open(ip);
    else void scanNetwork(true);
    return () => {
      intentionalClose.current = true;
      if (retry.current) window.clearTimeout(retry.current);
      socket.current?.close();
    };
  }, [ip, open, scanNetwork]);

  useEffect(() => {
    let wasHidden = document.visibilityState === "hidden";
    const refreshPlayerOnForeground = (): void => {
      if (document.visibilityState === "hidden") {
        wasHidden = true;
        return;
      }
      if (!wasHidden) return;
      wasHidden = false;
      if (!ip) return;
      playerSnapshotSeen.current = { playState: false, nowPlaying: false };
      playerResyncingRef.current = true;
      playerResyncStarted.current = performance.now();
      recordDiagnostic("resync", "started");
      setPlayerResyncing(true);
      setPlayState(null);
      setNowPlaying(null);
      if (playerResyncTimeout.current) window.clearTimeout(playerResyncTimeout.current);
      playerResyncTimeout.current = window.setTimeout(() => {
        playerResyncingRef.current = false;
        playerResyncTimeout.current = undefined;
        setPlayerResyncing(false);
        recordDiagnostic(
          "resync",
          "timed-out",
          Math.round(performance.now() - playerResyncStarted.current),
        );
      }, 3000);
      open(ip);
    };
    document.addEventListener("visibilitychange", refreshPlayerOnForeground);
    return () => document.removeEventListener("visibilitychange", refreshPlayerOnForeground);
  }, [ip, open]);

  useEffect(
    () => () => {
      if (playerResyncTimeout.current) window.clearTimeout(playerResyncTimeout.current);
    },
    [],
  );

  useEffect(() => {
    if (connected || !ip) return;
    const timer = window.setInterval(() => {
      if (attempt.current >= 2) void scanNetwork(true);
    }, 20000);
    return () => window.clearInterval(timer);
  }, [connected, ip, scanNetwork]);

  useEffect(() => {
    if (!connected || !ip) return;
    let live = true;
    const refresh = async (): Promise<void> => {
      try {
        await refreshPresetList(ip);
        if (live && !presetActionInFlight.current) {
          setPresetError("");
        }
      } catch {
        if (live) setPresetError("Couldn’t load presets. Try refreshing the list.");
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 30000);
    return () => {
      live = false;
      presetRefreshSequence.current += 1;
      window.clearInterval(timer);
    };
  }, [connected, ip, refreshPresetList]);

  const resolveUsbFavorites = useCallback(
    async (library: UsbLibrary, rootNodes: MediaNode[]): Promise<void> => {
      const requestId = ++usbFavoriteResolutionRequest.current;
      const favorites = usbFavorites;
      if (!favorites.length) {
        setUsbFavoriteAvailability({});
        return;
      }
      setUsbFavoriteAvailability(
        Object.fromEntries(favorites.map((favorite) => [favorite.id, null])),
      );
      const driveListings = new Map<string, Promise<MediaNode[]>>();
      const results = await Promise.all(
        favorites.map(async (favorite) => {
          try {
            if (favorite.path.length === 2) {
              const exact = rootNodes.find((node) => node.isContainer && node.id === favorite.id);
              const sameName = rootNodes.filter(
                (node) =>
                  node.isContainer &&
                  node.title.trim().toLocaleLowerCase() ===
                    favorite.name.trim().toLocaleLowerCase(),
              );
              const artist = exact ?? (sameName.length === 1 ? sameName[0] : undefined);
              return {
                oldId: favorite.id,
                available: !!artist,
                updated: artist
                  ? {
                      ...favorite,
                      id: artist.id,
                      name: artist.title,
                      path: [
                        { id: "0", name: library.name },
                        { id: artist.id, name: artist.title },
                      ],
                    }
                  : null,
              };
            }

            const drivePart = favorite.path[1];
            const artistPart = favorite.path[2];
            if (!drivePart || !artistPart) {
              return { oldId: favorite.id, available: false, updated: null };
            }
            const sameDriveName = rootNodes.filter(
              (node) =>
                node.isContainer &&
                node.title.trim().toLocaleLowerCase() === drivePart.name.trim().toLocaleLowerCase(),
            );
            const drive =
              rootNodes.find((node) => node.isContainer && node.id === drivePart.id) ??
              (sameDriveName.length === 1 ? sameDriveName[0] : undefined);
            if (!drive) return { oldId: favorite.id, available: false, updated: null };

            let listing = driveListings.get(drive.id);
            if (!listing) {
              listing = browseUsb(library, drive.id);
              driveListings.set(drive.id, listing);
            }
            const artistNodes = await listing;
            const sameArtistName = artistNodes.filter(
              (node) =>
                node.isContainer &&
                node.title.trim().toLocaleLowerCase() ===
                  artistPart.name.trim().toLocaleLowerCase(),
            );
            const artist =
              artistNodes.find((node) => node.isContainer && node.id === artistPart.id) ??
              (sameArtistName.length === 1 ? sameArtistName[0] : undefined);
            return {
              oldId: favorite.id,
              available: !!artist,
              updated: artist
                ? {
                    ...favorite,
                    id: artist.id,
                    name: artist.title,
                    path: [
                      { id: "0", name: library.name },
                      { id: drive.id, name: drive.title },
                      { id: artist.id, name: artist.title },
                    ],
                  }
                : null,
            };
          } catch {
            return { oldId: favorite.id, available: null, updated: null };
          }
        }),
      );
      if (requestId !== usbFavoriteResolutionRequest.current) return;
      const availability = Object.fromEntries(
        results.map((result) => [result.updated?.id ?? result.oldId, result.available]),
      );
      const updates = new Map(
        results.filter((result) => result.updated).map((result) => [result.oldId, result.updated!]),
      );
      setUsbFavoriteAvailability(availability);
      setUsbFavorites((current) => current.map((favorite) => updates.get(favorite.id) ?? favorite));
    },
    [usbFavorites],
  );

  const loadUsbRoot = useCallback(async () => {
    if (!connected || !ip) return;
    beginUsbNavigation("0");
    setUsbLoading(true);
    setUsbError("");
    try {
      const library = await findUsbLibrary(ip);
      if (!library) {
        setUsbLibrary(null);
        setUsbNodes([]);
        setUsbPath([]);
        usbRestoreTarget.current = null;
        usbNavigationPending.current = false;
        setUsbError(
          "No USB library was found. Check that a USB drive is connected to the streamer.",
        );
        return;
      }
      const nodes = (await browseUsb(library, "0")).map((node) => ({
        ...node,
        artUrl: node.artUrl || folderArtwork.current.get(node.id) || null,
      }));
      setUsbLibrary(library);
      setUsbNodes(nodes);
      tvUsbShortcutPath.current = null;
      setUsbPath([{ id: "0", name: library.name }]);
      void resolveUsbFavorites(library, nodes);
    } catch {
      usbRestoreTarget.current = null;
      usbNavigationPending.current = false;
      setUsbError("Couldn’t browse the USB library. Reconnect the streamer and try again.");
    } finally {
      setUsbLoading(false);
    }
  }, [beginUsbNavigation, connected, ip, resolveUsbFavorites]);

  useEffect(() => {
    if (page === "usb" && connected && !usbLibrary && !usbLoading && !usbError) void loadUsbRoot();
  }, [page, connected, loadUsbRoot, usbLibrary, usbLoading, usbError]);

  const saveIp = (): void => {
    const host = cleanHost(draftIp);
    if (!host) return;
    localStorage.setItem(STORAGE_KEY, host);
    setDraftIp(host);
    setIp(host);
    setDeviceName("");
    setFoundDevices([]);
    setShowSettings(false);
    setUsbLibrary(null);
    setUsbNodes([]);
  };

  const command = (params: Record<string, unknown>): void => {
    if (socket.current?.readyState === WebSocket.OPEN) {
      socket.current.send(JSON.stringify({ path: "/zone/play_control", params }));
    } else if (ip) open(ip);
  };

  const handlePlayback = async (intent: PlaybackIntent): Promise<void> => {
    if (playbackRequestInFlight.current) return;
    playbackRequestInFlight.current = true;
    setPlaybackPending(intent);
    setPlaybackFailed(false);
    const connection = socket.current;
    const read = (): PlaybackSnapshot | null =>
      connection && connection === socket.current && connection.readyState === WebSocket.OPEN
        ? playbackSnapshot(livePlayer.current)
        : null;
    const started = performance.now();
    const elapsed = (): number => Math.round(performance.now() - started);
    recordDiagnostic("control", `${intent} / requested / ${diagnosticPlayerState(read()?.state)}`);
    try {
      const result = await requestPlayback(intent, {
        read,
        send: (path, params) => {
          if (!connection || !read()) return false;
          connection.send(JSON.stringify({ path, params }));
          return true;
        },
        report: (event) => {
          if (event.event === "wake") recordDiagnostic("wake", event.result, elapsed());
          else recordDiagnostic("control", `${intent} / sent / ${event.verb}`, elapsed());
        },
      });
      recordDiagnostic(
        "control",
        `${intent} / ${result} / ${diagnosticPlayerState(read()?.state)}`,
        elapsed(),
      );
      setPlaybackFailed(result !== "confirmed" && connection === socket.current);
    } catch {
      recordDiagnostic("control", `${intent} / disconnected / unknown`, elapsed());
      setPlaybackFailed(connection === socket.current);
    } finally {
      playbackRequestInFlight.current = false;
      setPlaybackPending(null);
    }
  };

  useEffect(() => setPlaybackFailed(false), [ip, playState?.state]);

  const openDiagnostics = async (): Promise<void> => {
    setDiagnosticsBusy(true);
    setDiagnosticsMessage("");
    try {
      const { report } = await axnMedia.getDiagnostics();
      setDiagnostics(report);
    } catch {
      setDiagnosticsMessage("Couldn’t open diagnostics. Try again.");
    } finally {
      setDiagnosticsBusy(false);
    }
  };

  const exportDiagnostics = async (copy: boolean): Promise<void> => {
    setDiagnosticsMessage("");
    try {
      await axnMedia.exportDiagnostics({ copy });
      if (copy) setDiagnosticsMessage("Copied to clipboard.");
    } catch {
      setDiagnosticsMessage(copy ? "Couldn’t copy the report." : "Couldn’t open Android sharing.");
    }
  };

  useEffect(() => {
    const dialog = diagnosticsDialog.current;
    if (diagnostics !== null && dialog && !dialog.open) dialog.showModal();
  }, [diagnostics]);

  const recallPreset = (preset: DevicePreset | undefined): void => {
    if (preset?.id == null || socket.current?.readyState !== WebSocket.OPEN) return;
    socket.current.send(
      JSON.stringify({ path: "/zone/recall_preset", params: { preset: preset.id } }),
    );
    setUsbPlaybackActive(false);
    setPage("now-playing");
  };

  const visiblePlayState = playerResyncing ? null : playState;
  const visibleNowPlaying = playerResyncing ? null : nowPlaying;
  const radioPresets = presets.filter(isRadioPreset);
  const radioId = visiblePlayState?.metadata?.radio_id;
  const radioName = visiblePlayState?.metadata?.station || visibleNowPlaying?.source?.name || "";
  const playbackSourceText = [
    visibleNowPlaying?.source?.name,
    visibleNowPlaying?.source?.id,
    visiblePlayState?.metadata?.source,
    visiblePlayState?.metadata?.class,
    visiblePlayState?.metadata?.playback_source,
  ]
    .filter(Boolean)
    .join(" ");
  const reportedPlaybackKind = playbackKind(playbackSourceText);
  const isTidalConnect = reportedPlaybackKind === "tidal-connect";
  const isUsbPlayback = usbPlaybackActive || reportedPlaybackKind === "usb-library";
  const currentRadioIndex = radioPresets.findIndex(
    (preset) =>
      preset.id === radioId ||
      preset.airable_radio_id === radioId ||
      (!!radioName && preset.name?.toLowerCase() === radioName.toLowerCase()),
  );
  const stepRadio = (direction: -1 | 1): void => {
    if (isUsbPlayback) {
      command({ skip_track: direction });
      return;
    }
    if (isTidalConnect) {
      command({ skip_track: direction });
      return;
    }
    if (radioPresets.length < 1) {
      command({ skip_track: direction });
      return;
    }
    const baseIndex = currentRadioIndex < 0 ? (direction > 0 ? -1 : 0) : currentRadioIndex;
    const nextIndex = Math.max(0, Math.min(radioPresets.length - 1, baseIndex + direction));
    if (nextIndex !== currentRadioIndex) recallPreset(radioPresets[nextIndex]);
  };

  const retryArtwork = (): void => {
    setArtworkRetryPendingKey(artworkLookupKey);
    setArtworkRetry((serial) => serial + 1);
  };

  const onArtworkTouchEnd = (event: React.PointerEvent<HTMLElement>): void => {
    if (touchStartX.current == null) return;
    const delta = event.clientX - touchStartX.current;
    const deltaY = event.clientY - (touchStartY.current ?? event.clientY);
    touchStartX.current = null;
    touchStartY.current = null;
    if (Math.abs(delta) < 24 && Math.abs(deltaY) < 24) {
      const now = Date.now();
      if (now - lastArtworkTap.current < 360 && connected && !!artworkLookupKey) {
        retryArtwork();
        lastArtworkTap.current = 0;
      } else lastArtworkTap.current = now;
      return;
    }
    if (
      Math.abs(delta) < 55 ||
      Math.abs(delta) < Math.abs(deltaY) ||
      (!isUsbPlayback && radioPresets.length === 0)
    )
      return;
    const direction = delta < 0 ? "next" : "previous";
    setSwipeFeedback((current) => ({ direction, serial: (current?.serial ?? 0) + 1 }));
    if (swipeTimer.current) window.clearTimeout(swipeTimer.current);
    swipeTimer.current = window.setTimeout(() => setSwipeFeedback(null), 380);
    stepRadio(direction === "next" ? 1 : -1);
  };

  const isArtworkFile = (node: MediaNode): boolean =>
    /(?:folder|cover)\.(?:jpe?g|png|webp)$/i.test(node.title) || /imageitem/i.test(node.upnpClass);

  const isAudioTrack = (node: MediaNode): boolean =>
    !node.isContainer &&
    !isArtworkFile(node) &&
    (/audioitem/i.test(node.upnpClass) ||
      /\.(?:mp3|flac|wav|aiff?|m4a|aac|ogg|opus|wma)$/i.test(node.title));

  const isFavoriteArtistFolder = (node: MediaNode): boolean => {
    if (!node.isContainer) return false;
    if (usbPath.length === 2) return true;
    return usbPath.length === 1 && usbNodes.filter((item) => item.isContainer).length > 1;
  };

  const backUsb = async (): Promise<void> => {
    if (!usbLibrary) return;
    const fromFavorite = television && tvUsbShortcutPath.current === currentUsbPathKey;
    const parentPath = fromFavorite ? usbPath.slice(0, 1) : usbPath.slice(0, -1);
    const parent = parentPath[parentPath.length - 1];
    if (!parent) {
      if (usbList.current)
        usbScrollPositions.current.set(currentUsbPathKey, usbList.current.scrollTop);
      setPage(priorPage.current === "usb" ? "now-playing" : priorPage.current);
      return;
    }
    beginUsbNavigation(parentPath.map((part) => part.id).join("/"));
    setUsbLoading(true);
    try {
      setUsbNodes(
        (await browseUsb(usbLibrary, parent.id)).map((node) => ({
          ...node,
          artUrl: node.artUrl || folderArtwork.current.get(node.id) || null,
        })),
      );
      setUsbPath(parentPath);
      if (fromFavorite) tvUsbShortcutPath.current = null;
      setUsbError("");
    } catch {
      usbRestoreTarget.current = null;
      usbNavigationPending.current = false;
      setUsbError("This USB folder didn’t load. Try again.");
    } finally {
      setUsbLoading(false);
    }
  };

  const handleAndroidBack = (): void => {
    if (tvArtwork.pickerOpen) {
      tvArtwork.setPickerOpen(false);
      return;
    }
    if (tvArtwork.active) {
      tvArtwork.close();
      return;
    }
    if (tvArtwork.cancelSelection()) return;
    if (diagnostics !== null) {
      diagnosticsDialog.current?.close();
      return;
    }
    if (showSettings) {
      setShowSettings(false);
      return;
    }
    if (
      television &&
      page === "presets" &&
      (presetMenuId != null || renamePresetTarget || deletePresetTarget)
    ) {
      setPresetMenuId(null);
      setRenamePresetTarget(null);
      setDeletePresetTarget(null);
      return;
    }
    if (television && page === "usb" && usbLoading) return;
    const atListRoot =
      page === "queue" || page === "presets" || (page === "usb" && usbPath.length <= 1);
    if (television && atListRoot && focusActiveTvTab(tvShell.current)) return;
    if (page === "usb") {
      if (television && !usbLibrary) {
        setPage("now-playing");
        return;
      }
      void backUsb();
      return;
    }
    if (page === "presets" || page === "queue") {
      setPage("now-playing");
      return;
    }
    void axnMedia.minimize().catch(() => undefined);
  };

  useEffect(() => {
    const listener = (): void => handleAndroidBack();
    document.addEventListener("backbutton", listener);
    return () => document.removeEventListener("backbutton", listener);
  });

  const openUsbFolder = async (node: MediaNode): Promise<void> => {
    if (!usbLibrary || !node.isContainer) return;
    const nextPath = [...usbPath, { id: node.id, name: node.title }];
    beginUsbNavigation(nextPath.map((part) => part.id).join("/"));
    setUsbLoading(true);
    setUsbError("");
    try {
      const listed = await browseUsb(usbLibrary, node.id);
      const imageNode = listed.find(isArtworkFile);
      const art = imageNode?.resourceUrl ?? imageNode?.artUrl ?? null;
      if (art) folderArtwork.current.set(node.id, art);
      const nodes = listed
        .filter((item) => !isArtworkFile(item))
        .map((item) => ({
          ...item,
          artUrl:
            item.artUrl || (item.isContainer ? folderArtwork.current.get(item.id) : art) || null,
        }));
      setUsbNodes(nodes);
      setUsbPath(nextPath);
    } catch {
      usbRestoreTarget.current = null;
      usbNavigationPending.current = false;
      setUsbError("This USB folder didn’t open. Try going back and opening it again.");
    } finally {
      setUsbLoading(false);
    }
  };

  const toggleUsbFavorite = (node: MediaNode): void => {
    if (!isFavoriteArtistFolder(node)) return;
    const matchingName = usbFavorites.filter(
      (favorite) =>
        favorite.name.trim().toLocaleLowerCase() === node.title.trim().toLocaleLowerCase(),
    );
    const existing =
      usbFavorites.find((favorite) => favorite.id === node.id) ??
      (matchingName.length === 1 ? matchingName[0] : undefined);
    setUsbFavorites((favorites) =>
      existing
        ? favorites.filter((favorite) => favorite.id !== existing.id)
        : [
            ...favorites,
            {
              id: node.id,
              name: node.title,
              path: [...usbPath, { id: node.id, name: node.title }],
            },
          ],
    );
    setUsbFavoriteAvailability((availability) => {
      const next = { ...availability };
      if (existing) delete next[existing.id];
      else next[node.id] = true;
      return next;
    });
  };

  const removeUsbFavorite = (favoriteId: string): void => {
    setUsbFavorites((favorites) => favorites.filter((favorite) => favorite.id !== favoriteId));
    setUsbFavoriteAvailability((availability) => {
      const next = { ...availability };
      delete next[favoriteId];
      return next;
    });
  };

  const openUsbFavorite = async (favorite: UsbFavorite): Promise<void> => {
    if (!usbLibrary || usbPath.length !== 1) return;
    beginUsbNavigation(favorite.path.map((part) => part.id).join("/"));
    setUsbLoading(true);
    setUsbError("");
    try {
      const markUnavailable = (): void => {
        usbRestoreTarget.current = null;
        usbNavigationPending.current = false;
        setUsbFavoriteAvailability((current) => ({ ...current, [favorite.id]: false }));
      };
      let target: MediaNode | undefined;
      let nextPath: UsbPathPart[];
      if (favorite.path.length === 2) {
        const sameName = usbNodes.filter(
          (node) =>
            node.isContainer &&
            node.title.trim().toLocaleLowerCase() === favorite.name.trim().toLocaleLowerCase(),
        );
        target =
          usbNodes.find((node) => node.isContainer && node.id === favorite.id) ??
          (sameName.length === 1 ? sameName[0] : undefined);
        if (!target) {
          markUnavailable();
          return;
        }
        nextPath = [
          { id: "0", name: usbLibrary.name },
          { id: target.id, name: target.title },
        ];
      } else {
        const drivePart = favorite.path[1];
        const artistPart = favorite.path[2];
        if (!drivePart || !artistPart) {
          markUnavailable();
          return;
        }
        const matchingDriveNames = usbNodes.filter(
          (node) =>
            node.isContainer &&
            node.title.trim().toLocaleLowerCase() === drivePart.name.trim().toLocaleLowerCase(),
        );
        const drive =
          usbNodes.find((node) => node.isContainer && node.id === drivePart.id) ??
          (matchingDriveNames.length === 1 ? matchingDriveNames[0] : undefined);
        if (!drive) {
          markUnavailable();
          return;
        }
        const artistNodes = await browseUsb(usbLibrary, drive.id);
        const matchingArtistNames = artistNodes.filter(
          (node) =>
            node.isContainer &&
            node.title.trim().toLocaleLowerCase() === artistPart.name.trim().toLocaleLowerCase(),
        );
        target =
          artistNodes.find((node) => node.isContainer && node.id === artistPart.id) ??
          (matchingArtistNames.length === 1 ? matchingArtistNames[0] : undefined);
        if (!target) {
          markUnavailable();
          return;
        }
        nextPath = [
          { id: "0", name: usbLibrary.name },
          { id: drive.id, name: drive.title },
          { id: target.id, name: target.title },
        ];
      }
      const targetPathKey = nextPath.map((part) => part.id).join("/");
      usbRestoreTarget.current = targetPathKey;
      const nodes = (await browseUsb(usbLibrary, target.id)).map((node) => ({
        ...node,
        artUrl: node.artUrl || folderArtwork.current.get(node.id) || null,
      }));
      setUsbNodes(nodes);
      if (television) tvUsbShortcutPath.current = targetPathKey;
      setUsbPath(nextPath);
      setUsbFavorites((favorites) =>
        favorites.map((item) =>
          item.id === favorite.id
            ? { ...item, id: target.id, name: target.title, path: nextPath }
            : item,
        ),
      );
      setUsbFavoriteAvailability((current) => ({ ...current, [target.id]: true }));
    } catch {
      usbRestoreTarget.current = null;
      usbNavigationPending.current = false;
      setUsbError("This favorite couldn’t be opened. Check that the USB drive is available.");
    } finally {
      setUsbLoading(false);
    }
  };

  const playUsb = async (node: MediaNode): Promise<void> => {
    if (!usbLibrary || !ip || node.isContainer) return;
    setPlayingUsbId(node.id);
    setUsbError("");
    try {
      await playUsbTrack(ip, usbLibrary, node.id);
      setUsbPlaybackActive(true);
      setPage("now-playing");
    } catch {
      setUsbError("The streamer couldn’t play this USB track. Try again after the library loads.");
    } finally {
      setPlayingUsbId(null);
    }
  };

  const playAlbum = async (): Promise<void> => {
    if (!usbLibrary || !ip || usbPath.length < 2) return;
    const firstTrack = usbNodes.find(isAudioTrack);
    if (!firstTrack) return;
    setPlayingUsbId(firstTrack.id);
    setUsbError("");
    try {
      await playUsbAlbum(ip, usbLibrary, usbPath[usbPath.length - 1].id, firstTrack.id);
      command({ mode_repeat: "off" });
      setUsbPlaybackActive(true);
      setPage("now-playing");
    } catch {
      setUsbError("The streamer couldn’t start this album. Try again after the library loads.");
    } finally {
      setPlayingUsbId(null);
    }
  };

  const metadata = visiblePlayState?.metadata;
  const display = visibleNowPlaying?.display;
  const radioSignals = playbackSourceText;
  const isRadio =
    /radio/i.test(radioSignals) || metadata?.station != null || metadata?.radio_id != null;
  const displayedTrack = display?.line2?.trim() ?? "";
  const stationTitle = metadata?.title?.trim();
  const trackPair =
    splitArtistAndTitle(displayedTrack) ??
    splitArtistAndTitle(display?.line1) ??
    splitArtistAndTitle(stationTitle) ??
    splitArtistAndTitle(metadata?.artist);
  const parsedArtist = trackPair?.[0] ?? "";
  const parsedTitle = trackPair?.[1] ?? "";
  const artistField = metadata?.artist?.trim() ?? "";
  const artistFieldIsStation = artistField.toLowerCase() === radioName.toLowerCase();
  const hasSeparateRadioArtist =
    !!artistField && !artistField.includes(" - ") && !artistFieldIsStation;
  const radioArtist = hasSeparateRadioArtist ? artistField : parsedArtist;
  const stationTitlePair = splitArtistAndTitle(stationTitle);
  const separateRadioTitle =
    stationTitle &&
    stationTitle.toLowerCase() !== radioName.toLowerCase() &&
    (!stationTitlePair ||
      (hasSeparateRadioArtist && stationTitlePair[0].toLowerCase() !== artistField.toLowerCase()))
      ? stationTitle
      : "";
  const baseTitle = playerResyncing
    ? "Refreshing player…"
    : isRadio
      ? separateRadioTitle
        ? separateRadioTitle
        : parsedTitle || (displayedTrack && !parsedArtist ? displayedTrack : "Live radio")
      : display?.line1 || metadata?.title || (connected ? "Nothing playing" : "Connecting…");
  const baseArtist = isRadio ? radioArtist || "" : display?.line2 || metadata?.artist || "";
  const baseAlbum = display?.line3 || metadata?.album || "";
  const artworkLookupKey = [baseArtist, baseTitle, baseAlbum]
    .map((part) => part.trim().toLowerCase())
    .join("\u0000");
  const activeOnlineArtwork = onlineArtwork?.key === artworkLookupKey ? onlineArtwork : null;
  const manualArtworkRetry = artworkRetryPendingKey === artworkLookupKey && !!artworkLookupKey;
  useEffect(() => {
    if (artworkRetryPendingKey && artworkRetryPendingKey !== artworkLookupKey)
      setArtworkRetryPendingKey("");
  }, [artworkRetryPendingKey, artworkLookupKey]);
  const title = activeOnlineArtwork?.title || baseTitle;
  const artist = activeOnlineArtwork?.artist || baseArtist;
  const album = activeOnlineArtwork?.album || baseAlbum;
  const rawArtwork =
    metadata?.art_url || display?.art_url || metadata?.artwork_url || metadata?.image_url || "";
  const resolvedOnlineArt = activeOnlineArtwork?.url || "";
  const artworkStationForLookup = isRadio ? radioName || baseTitle : "";
  const preferredArtwork = isRadio
    ? resolvedOnlineArt || rawArtwork
    : rawArtwork || resolvedOnlineArt;
  const artwork = preferredArtwork ? absoluteArtworkUrl(preferredArtwork, ip) : "";
  const fallbackArtwork =
    isRadio && resolvedOnlineArt && rawArtwork
      ? absoluteArtworkUrl(rawArtwork, ip)
      : !isRadio && rawArtwork && resolvedOnlineArt
        ? absoluteArtworkUrl(resolvedOnlineArt, ip)
        : "";
  const currentStation = radioName || (isRadio ? title : "");
  const isPlaying = visiblePlayState?.state === "play";
  const durationValue = metadata?.duration ?? display?.progress?.duration ?? null;
  const positionValue = visiblePlayState?.position ?? display?.progress?.position ?? null;
  const duration = typeof durationValue === "number" ? durationValue : null;
  const position = typeof positionValue === "number" ? positionValue : null;
  const showTrackProgress =
    connected &&
    !isRadio &&
    (isUsbPlayback || isTidalConnect) &&
    duration != null &&
    Number.isFinite(duration) &&
    duration > 0 &&
    position != null &&
    Number.isFinite(position);
  const boundedPosition =
    duration != null && position != null ? Math.max(0, Math.min(position, duration)) : 0;
  const progressPercent =
    showTrackProgress && duration
      ? Math.max(0, Math.min(100, (boundedPosition / duration) * 100))
      : 0;
  const signalFacts = [
    metadata?.codec,
    metadata?.sample_rate
      ? `${(metadata.sample_rate / 1000).toFixed(metadata.sample_rate % 1000 ? 1 : 0)} kHz`
      : null,
    metadata?.bit_depth ? `${metadata.bit_depth}-bit` : null,
    metadata?.bitrate ? `${Math.round(metadata.bitrate / 1000)} kbps` : null,
    metadata?.mqa && metadata.mqa !== "none" ? `MQA ${metadata.mqa}` : null,
  ].filter((item): item is string => !!item);

  const canLookUpTrackArt = !!baseArtist && !!baseTitle && baseTitle !== "Live radio";
  const hasRadioParadiseFeed = /radio paradise/i.test(artworkStationForLookup);
  const canRetryTvArtwork =
    connected && !!artworkLookupKey && (canLookUpTrackArt || hasRadioParadiseFeed);
  const onArtworkSelect = (): void => {
    tvArtwork.select(artworkLookupKey, () => {
      if (canRetryTvArtwork && !manualArtworkRetry) retryArtwork();
    });
  };

  useEffect(() => {
    let live = true;
    if (
      !connected ||
      (rawArtwork && !isRadio && !manualArtworkRetry) ||
      (!canLookUpTrackArt && !hasRadioParadiseFeed)
    )
      return () => {
        live = false;
      };
    let nativeArtworkFound = false;
    const timer = window.setTimeout(
      () => {
        if (nativeArtworkFound) return;
        const lookupStarted = performance.now();
        void axnMedia
          .lookupArtwork({
            artist: baseArtist,
            album: isRadio ? "" : baseAlbum,
            title: baseTitle,
            station: artworkStationForLookup,
            radio: isRadio,
            forceRefresh: manualArtworkRetry,
          })
          .then(
            ({ url, artist: matchedArtist, title: matchedTitle, album: matchedAlbum, source }) => {
              if (live)
                recordDiagnostic(
                  "artwork",
                  `${url ? source || "online-cover" : "online-search"} / ${url ? "found" : "missing"}`,
                  Math.round(performance.now() - lookupStarted),
                );
              if (live && (url || matchedArtist || matchedTitle))
                setOnlineArtwork({
                  key: artworkLookupKey,
                  url,
                  artist: matchedArtist || baseArtist,
                  title: matchedTitle || baseTitle,
                  album: matchedAlbum || baseAlbum,
                  source,
                  refreshVersion: manualArtworkRetry ? artworkRetry : 0,
                });
            },
          )
          .catch(() => {
            if (live)
              recordDiagnostic(
                "artwork",
                "online-search / failed",
                Math.round(performance.now() - lookupStarted),
              );
          })
          .finally(() => {
            if (live && manualArtworkRetry) setArtworkRetryPendingKey("");
          });
      },
      manualArtworkRetry ? 0 : 500,
    );
    if (!manualArtworkRetry) {
      void axnMedia
        .getNotificationArtwork({
          artist: baseArtist,
          album: isRadio ? "" : baseAlbum,
          title: baseTitle,
          radio: isRadio,
        })
        .then(({ url, dataUrl, source }) => {
          if (!live || !url) return;
          nativeArtworkFound = true;
          window.clearTimeout(timer);
          setOnlineArtwork({
            key: artworkLookupKey,
            url,
            artist: baseArtist,
            title: baseTitle,
            album: baseAlbum,
            dataUrl,
            source,
          });
        })
        .catch(() => undefined);
    }
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [
    connected,
    rawArtwork,
    baseArtist,
    baseAlbum,
    baseTitle,
    canLookUpTrackArt,
    hasRadioParadiseFeed,
    artworkLookupKey,
    isRadio,
    radioName,
    artworkStationForLookup,
    manualArtworkRetry,
    artworkRetry,
    artworkResumeSerial,
  ]);

  useEffect(() => {
    if (!connected || !resolvedOnlineArt) return;
    void axnMedia
      .updateNotificationArtwork({
        url: absoluteArtworkUrl(resolvedOnlineArt, ip),
        artist: baseArtist,
        album: isRadio ? "" : baseAlbum,
        title: baseTitle,
      })
      .catch(() => undefined);
  }, [
    connected,
    resolvedOnlineArt,
    artworkLookupKey,
    ip,
    baseArtist,
    baseAlbum,
    baseTitle,
    isRadio,
  ]);

  useEffect(() => {
    if (isRadio || isTidalConnect) setUsbPlaybackActive(false);
  }, [isRadio, isTidalConnect]);

  const tvPanel =
    diagnostics !== null
      ? "dialog[open]"
      : showSettings
        ? ".mobile-setup"
        : page !== "presets"
          ? null
          : renamePresetTarget
            ? ".mobile-preset-rename"
            : deletePresetTarget
              ? ".mobile-preset-confirm"
              : presetMenuId != null
                ? ".mobile-preset-menu"
                : null;
  const tvArtworkAvailable =
    television && page === "now-playing" && !tvPanel && connected && !playerResyncing;
  const tvArtwork = useTvArtworkView(television, tvArtworkAvailable);
  const tvArtworkActive = tvArtwork.active && page === "now-playing";
  const tvArtworkOpen = tvArtwork.view === "cover" && tvArtworkActive;
  const libraryScene = tvArtworkActive && tvArtwork.scene === "library";
  const tvArtworkCaptionVisible = tvArtworkOpen && tvArtwork.captionVisible;
  const libraryMeterPlaying =
    tvArtworkOpen && connected && isPlaying && (isRadio || isUsbPlayback || isTidalConnect);
  const artworkPanel = tvArtwork.pickerOpen ? ".tv-scenes-picker" : ".tv-artwork-controls";
  const tvShell = useTvNavigation(
    television,
    page === "usb" ? `usb/${ip}/${currentUsbPathKey}` : page,
    tvArtworkOpen ? artworkPanel : tvArtworkActive ? ".tv-art-backdrop" : tvPanel,
    page !== "usb" || !usbLoading,
    page !== "now-playing",
    tvArtworkOpen && !tvArtwork.pickerOpen ? tvArtwork.setCaptionVisible : undefined,
  );
  const ArtworkFrame = television ? "button" : "div";
  const ArtworkPlaceholder = television ? "span" : "div";
  const TvCaptionContent = libraryScene ? "div" : "span";
  const liveIndicator = isRadio && connected && (
    <span className="mobile-live-indicator" aria-label="Live radio stream">
      LIVE
    </span>
  );
  const tvArtworkLabel = tvArtworkActive
    ? tvArtworkCaptionVisible
      ? [title, artist].filter(Boolean).join(" · ")
      : "Full-screen album artwork"
    : canRetryTvArtwork
      ? "Album artwork. Press OK to view full screen. Press OK twice to retry the artwork search."
      : "Album artwork. Press OK to view full screen.";
  const tvCaption = (
    <TvCaptionContent
      className="tv-art-caption-content"
      data-visible={tvArtwork.captionVisible ? "" : undefined}
      aria-hidden={!tvArtworkCaptionVisible}
    >
      {libraryScene ? (
        <ScrollingLine key={title} className="tv-art-title">
          {title}
        </ScrollingLine>
      ) : (
        <span className="tv-art-title">{title}</span>
      )}
      <span className="tv-art-artist">{artist}</span>
      <span className="tv-art-status">
        {liveIndicator ||
          (showTrackProgress && duration != null && (
            <span className="tv-art-progress">
              <span>{formatPlaybackTime(boundedPosition)}</span>
              <span className="mobile-progress-track">
                <span className="mobile-progress-fill" style={{ width: `${progressPercent}%` }} />
              </span>
              <span>{formatPlaybackTime(duration)}</span>
            </span>
          ))}
      </span>
    </TvCaptionContent>
  );

  return (
    <main
      className={television ? "mobile-shell tv-shell" : "mobile-shell"}
      ref={television ? tvShell : undefined}
      data-tv-artwork-view={tvArtworkActive ? tvArtwork.view : undefined}
      data-tv-artwork-scene={libraryScene ? "library" : undefined}
    >
      <header className="mobile-header" inert={tvArtworkActive || undefined}>
        <div>
          <span className="mobile-eyebrow">TASTYTUNES</span>
          <h1>
            {page === "now-playing"
              ? "Now Playing"
              : page === "queue"
                ? "Queue"
                : page === "presets"
                  ? "Presets"
                  : "USB Library"}
          </h1>
        </div>
        <button
          className="mobile-icon"
          aria-label="Device settings"
          data-tv-focus={television ? "settings" : undefined}
          onClick={() => {
            setDraftIp(ip);
            setShowSettings((shown) => !shown);
          }}
        >
          <Settings2 size={20} />
        </button>
      </header>

      {showSettings && (
        <section className="mobile-setup">
          {foundDevices.length > 1 && (
            <div className="mobile-found-devices">
              <label>Found on your network</label>
              {foundDevices.map((device) => (
                <button
                  key={device.udn || device.host}
                  className="mobile-found-device"
                  onClick={() => {
                    localStorage.setItem(STORAGE_KEY, device.host);
                    setIp(device.host);
                    setDeviceName(device.name || device.model);
                    setShowSettings(false);
                  }}
                >
                  <Radio size={17} />
                  <span>{device.name || device.model || device.host}</span>
                  <small>{device.host}</small>
                </button>
              ))}
            </div>
          )}
          <label htmlFor="device-ip">Cambridge Audio device IP</label>
          <div className="mobile-ip-row">
            <input
              id="device-ip"
              inputMode="decimal"
              autoCapitalize="none"
              placeholder="192.168.1.50"
              value={draftIp}
              onChange={(event) => setDraftIp(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") saveIp();
              }}
            />
            <button onClick={saveIp}>
              <Link2 size={16} /> Connect
            </button>
          </div>
          <div className="mobile-setup-actions">
            <button
              className="mobile-text-button"
              disabled={scanning}
              onClick={() => void scanNetwork(false)}
            >
              {scanning ? (
                <LoaderCircle className="mobile-spinner" size={15} />
              ) : (
                <Search size={15} />
              )}
              Search network
            </button>
            <p>
              Automatic search uses your home network. Or enter the IP shown in StreamMagic or your
              router.
            </p>
            <button
              className="mobile-text-button mobile-diagnostics-link"
              disabled={diagnosticsBusy}
              onClick={() => void openDiagnostics()}
            >
              Diagnostics
            </button>
            {diagnostics === null && diagnosticsMessage && (
              <p role="status">{diagnosticsMessage}</p>
            )}
          </div>
        </section>
      )}

      {diagnostics !== null && (
        <dialog
          className="mobile-diagnostics"
          ref={diagnosticsDialog}
          aria-labelledby="diagnostics-title"
          onClose={() => {
            setDiagnostics(null);
            setDiagnosticsMessage("");
          }}
        >
          <h2 id="diagnostics-title">Diagnostics</h2>
          <pre tabIndex={0}>{diagnostics}</pre>
          <div className="mobile-diagnostics-actions">
            <button
              className="mobile-text-button"
              onClick={() => diagnosticsDialog.current?.close()}
            >
              Close
            </button>
            <button className="mobile-text-button" onClick={() => void exportDiagnostics(true)}>
              Copy
            </button>
            <button className="mobile-text-button" onClick={() => void exportDiagnostics(false)}>
              Share diagnostics
            </button>
          </div>
          {diagnosticsMessage && <p role="status">{diagnosticsMessage}</p>}
        </dialog>
      )}

      {page === "now-playing" && (
        <section className="mobile-player" aria-live="polite">
          {television && (
            <div className="tv-art-backdrop" aria-hidden="true">
              {tvArtworkActive && !libraryScene && tvArtworkImage && (
                <img src={tvArtworkImage} alt="" />
              )}
            </div>
          )}
          {libraryScene && (
            <Suspense fallback={null}>
              <TvLibrary
                caption={tvCaption}
                artwork={tvArtworkImage}
                playing={libraryMeterPlaying}
              />
            </Suspense>
          )}
          {tvArtworkOpen && (
            <div className="tv-artwork-controls">
              {tvArtwork.pickerOpen ? (
                <div className="tv-scenes-picker" role="menu" aria-label="Scenes">
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={!libraryScene}
                    data-tv-start={!libraryScene ? "" : undefined}
                    onClick={() => tvArtwork.pickScene("cover")}
                  >
                    Cover
                  </button>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={libraryScene}
                    data-tv-start={libraryScene ? "" : undefined}
                    onClick={() => tvArtwork.pickScene("library")}
                  >
                    Library
                  </button>
                </div>
              ) : (
                <button
                  className="tv-scenes-trigger"
                  type="button"
                  aria-label="Scenes. Press OK to choose between Cover and Library."
                  onClick={() => tvArtwork.setPickerOpen(true)}
                >
                  Scenes
                </button>
              )}
            </div>
          )}
          <ArtworkFrame
            key={swipeFeedback?.serial ?? 0}
            ref={television ? tvArtwork.attachArtwork : undefined}
            className="mobile-art-frame"
            data-swipe={swipeFeedback?.direction}
            data-tv-start={television ? "" : undefined}
            data-tv-focus={television ? "artwork" : undefined}
            type={television ? "button" : undefined}
            tabIndex={tvArtworkActive ? -1 : undefined}
            aria-label={television ? tvArtworkLabel : undefined}
            aria-disabled={television ? tvArtworkActive || !tvArtworkAvailable : undefined}
            onClick={television && !tvArtworkActive ? onArtworkSelect : undefined}
            onBlur={television ? tvArtwork.cancelSelection : undefined}
            onPointerDown={
              television
                ? undefined
                : (event) => {
                    touchStartX.current = event.clientX;
                    touchStartY.current = event.clientY;
                  }
            }
            onPointerUp={television ? undefined : onArtworkTouchEnd}
            onPointerCancel={
              television
                ? undefined
                : () => {
                    touchStartX.current = null;
                    touchStartY.current = null;
                  }
            }
            title={
              television
                ? undefined
                : isUsbPlayback
                  ? "Swipe to move through songs"
                  : radioPresets.length > 1
                    ? "Swipe to change radio station"
                    : undefined
            }
          >
            <ArtworkImage
              url={artwork}
              fallbackUrl={fallbackArtwork}
              className="mobile-art"
              alt="Album artwork"
              serviceDataUrl={
                preferredArtwork === resolvedOnlineArt ? activeOnlineArtwork?.dataUrl : undefined
              }
              diagnosticSource={
                connected && !playerResyncing
                  ? !artwork
                    ? "vinyl"
                    : preferredArtwork === resolvedOnlineArt
                      ? (activeOnlineArtwork?.source ?? "online-cover")
                      : isRadio
                        ? "station-logo"
                        : "streamer-art"
                  : undefined
              }
              diagnosticFallbackSource={
                fallbackArtwork
                  ? isRadio
                    ? "station-logo"
                    : (activeOnlineArtwork?.source ?? "online-cover")
                  : undefined
              }
              refreshVersion={activeOnlineArtwork?.refreshVersion}
              onArtworkChange={television ? setTvArtworkImage : undefined}
              fallback={
                <ArtworkPlaceholder className="mobile-art-placeholder">
                  <VinylIcon className="mobile-vinyl" size={112} strokeWidth={1.15} />
                </ArtworkPlaceholder>
              }
            />
            {artworkRetryPendingKey === artworkLookupKey && !!artworkLookupKey && (
              <LoaderCircle className="mobile-art-retry-spinner" size={13} aria-label="" />
            )}
            {television && !libraryScene && <span className="tv-art-caption">{tvCaption}</span>}
          </ArtworkFrame>
          <div className="mobile-track" inert={tvArtworkActive || undefined}>
            {artist && <ScrollingLine className="mobile-artist-line">{artist}</ScrollingLine>}
            <ScrollingLine className="mobile-title-line">{title}</ScrollingLine>
            {album && !isRadio && <span className="mobile-album-line">{album}</span>}
            {!artist && !album && !connected && (
              <span>{discoveryMessage || "Searching for your streamer…"}</span>
            )}
            {television && isRadio ? (
              <div className="tv-station">
                {currentStation && <small className="mobile-radio-status">{currentStation}</small>}
                {liveIndicator}
              </div>
            ) : isRadio && currentStation ? (
              <small className="mobile-radio-status">Station playing: {currentStation}</small>
            ) : null}
            {(signalFacts.length > 0 || metadata?.lossless) && (
              <div className="mobile-signal-facts" aria-label="Audio format">
                {signalFacts.map((fact) => (
                  <span key={fact}>{fact}</span>
                ))}
                {metadata?.lossless && <i title="Lossless audio" aria-label="Lossless audio" />}
              </div>
            )}
            {showTrackProgress && duration != null && position != null && (
              <div
                className="mobile-progress"
                role="progressbar"
                aria-label="Track progress"
                aria-valuemin={0}
                aria-valuemax={Math.floor(duration)}
                aria-valuenow={Math.floor(boundedPosition)}
              >
                <div className="mobile-progress-track">
                  <div className="mobile-progress-fill" style={{ width: `${progressPercent}%` }} />
                </div>
                <div className="mobile-progress-times">
                  <span>{formatPlaybackTime(boundedPosition)}</span>
                  <span>{formatPlaybackTime(duration)}</span>
                </div>
              </div>
            )}
            {!television && isRadio && connected && (
              <div className="mobile-live-indicator" aria-label="Live radio stream">
                LIVE
              </div>
            )}
            {isTidalConnect ? (
              <small className="mobile-swipe-hint">Playing over Tidal Connect</small>
            ) : !television && isUsbPlayback ? (
              <small className="mobile-swipe-hint">Swipe artwork to move through songs</small>
            ) : !television && radioPresets.length > 1 ? (
              <small className="mobile-swipe-hint">Swipe artwork to change station</small>
            ) : null}
          </div>
          <div className="mobile-transport" inert={tvArtworkActive || undefined}>
            <button
              className="mobile-skip"
              aria-label="Previous station or track"
              data-tv-focus={television ? "previous" : undefined}
              disabled={!connected || playerResyncing}
              onClick={() => stepRadio(-1)}
            >
              <span className="mobile-control-face">
                <SkipBack size={21} strokeWidth={2.2} />
              </span>
              <small>Previous</small>
            </button>
            <button
              className="mobile-play"
              data-tv-focus={television ? "play" : undefined}
              aria-label={
                playbackFailed
                  ? `${isPlaying ? "Pause" : "Play"} again, no response`
                  : isPlaying
                    ? "Pause"
                    : "Play"
              }
              aria-busy={!!playbackPending}
              aria-disabled={television && !!playbackPending ? true : undefined}
              disabled={!connected || playerResyncing || (!television && !!playbackPending)}
              onClick={() => void handlePlayback(isPlaying ? "pause" : "play")}
            >
              <span className="mobile-control-face">
                {isPlaying ? (
                  <Pause size={22} fill="currentColor" />
                ) : (
                  <Play size={22} fill="currentColor" />
                )}
              </span>
              <small>
                {playbackPending === "play"
                  ? "Starting…"
                  : playbackPending === "pause"
                    ? "Pausing…"
                    : playbackFailed
                      ? "No response"
                      : isPlaying
                        ? "Pause"
                        : "Play"}
              </small>
            </button>
            <button
              className="mobile-skip"
              aria-label="Next station or track"
              data-tv-focus={television ? "next" : undefined}
              disabled={!connected || playerResyncing}
              onClick={() => stepRadio(1)}
            >
              <span className="mobile-control-face">
                <SkipForward size={21} strokeWidth={2.2} />
              </span>
              <small>Next</small>
            </button>
          </div>
        </section>
      )}

      {page === "presets" && (
        <section className="mobile-list-page">
          <div className="mobile-list-heading">
            <span>{presets.length ? `${presets.length} saved presets` : "Device presets"}</span>
            <button
              className="mobile-icon small"
              aria-label="Refresh presets"
              disabled={presetBusyId != null}
              onClick={() =>
                ip &&
                void refreshPresetList(ip)
                  .then(() => setPresetError(""))
                  .catch(() => setPresetError("Couldn’t refresh presets."))
              }
            >
              <RefreshCw size={16} />
            </button>
          </div>
          {presetError && <p className="mobile-inline-error">{presetError}</p>}
          {!connected ? (
            <div className="mobile-empty">
              <Radio size={28} />
              <p>Connect to your streamer to load its presets.</p>
            </div>
          ) : presets.length === 0 ? (
            <div className="mobile-empty">
              <Radio size={28} />
              <p>No presets are saved on this streamer.</p>
            </div>
          ) : (
            <div className="mobile-preset-list">
              {presets.map((preset, index) => (
                <div className="mobile-preset-entry" key={preset.id}>
                  <div className="mobile-preset-row">
                    <button
                      className="mobile-preset"
                      data-tv-focus={television ? `preset/${preset.id}` : undefined}
                      onClick={() => recallPreset(preset)}
                    >
                      {preset.art_url ? (
                        <img src={preset.art_url} alt="" />
                      ) : (
                        <span className="mobile-preset-glyph">
                          {isRadioPreset(preset) ? <Radio size={21} /> : <Disc3 size={21} />}
                        </span>
                      )}
                      <span className="mobile-preset-copy">
                        <strong>{preset.name || `Preset ${preset.id}`}</strong>
                        <small>
                          {isRadioPreset(preset)
                            ? "Internet radio"
                            : preset.type || "Streamer preset"}
                        </small>
                      </span>
                      <Play size={17} />
                    </button>
                    <button
                      className="mobile-preset-options"
                      data-tv-focus={television ? `preset-options/${preset.id}` : undefined}
                      aria-label={`Options for ${preset.name || "preset"}`}
                      aria-expanded={presetMenuId === preset.id}
                      onClick={() =>
                        setPresetMenuId((current) => (current === preset.id ? null : preset.id))
                      }
                    >
                      <MoreVertical size={19} />
                    </button>
                  </div>
                  {presetMenuId === preset.id && (
                    <div className="mobile-preset-menu" role="menu">
                      <button
                        role="menuitem"
                        disabled={index === 0 || presetBusyId != null}
                        onClick={() => void presetUpdate(preset, "up")}
                      >
                        <ArrowUp size={15} /> Move up
                      </button>
                      <button
                        role="menuitem"
                        disabled={index === presets.length - 1 || presetBusyId != null}
                        onClick={() => void presetUpdate(preset, "down")}
                      >
                        <ArrowDown size={15} /> Move down
                      </button>
                      <button
                        role="menuitem"
                        disabled={presetBusyId != null}
                        onClick={() => {
                          setRenamePresetTarget(preset);
                          setRenamePresetDraft(preset.name || "");
                          setPresetMenuId(null);
                        }}
                      >
                        <Pencil size={15} /> Rename
                      </button>
                      <button
                        role="menuitem"
                        className="is-destructive"
                        disabled={presetBusyId != null}
                        onClick={() => {
                          setDeletePresetTarget(preset);
                          setPresetMenuId(null);
                        }}
                      >
                        <Trash2 size={15} /> Delete
                      </button>
                    </div>
                  )}
                  {renamePresetTarget?.id === preset.id && (
                    <form
                      className="mobile-preset-rename"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void savePresetName();
                      }}
                    >
                      <input
                        aria-label="Preset name"
                        value={renamePresetDraft}
                        maxLength={48}
                        autoFocus
                        onChange={(event) => setRenamePresetDraft(event.target.value)}
                      />
                      <button
                        type="submit"
                        disabled={!renamePresetDraft.trim() || presetBusyId != null}
                      >
                        Save
                      </button>
                      <button type="button" onClick={() => setRenamePresetTarget(null)}>
                        Cancel
                      </button>
                    </form>
                  )}
                  {deletePresetTarget?.id === preset.id && (
                    <div className="mobile-preset-confirm" role="dialog" aria-modal="true">
                      <span>
                        Delete “{deletePresetTarget.name || `Preset ${deletePresetTarget.id}`}” from
                        slot {deletePresetTarget.id}?
                      </span>
                      <button
                        disabled={presetBusyId != null}
                        onClick={() => void presetUpdate(deletePresetTarget, "delete")}
                      >
                        Delete
                      </button>
                      <button
                        data-tv-start={television ? "" : undefined}
                        onClick={() => setDeletePresetTarget(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {page === "queue" && (
        <section className="mobile-list-page">
          <div className="mobile-list-heading">
            <span>
              {queue?.items?.length ? `${queue.items.length} queued tracks` : "Playback queue"}
            </span>
            <button
              className="mobile-icon small"
              aria-label="Refresh queue"
              onClick={() =>
                socket.current?.readyState === WebSocket.OPEN &&
                socket.current.send(JSON.stringify({ path: "/queue/list" }))
              }
            >
              <RefreshCw size={16} />
            </button>
          </div>
          {!connected ? (
            <div className="mobile-empty">
              <Radio size={28} />
              <p>Connect to your streamer to view its queue.</p>
            </div>
          ) : !queue?.items?.length ? (
            <div className="mobile-empty">
              <Disc3 size={27} />
              <p>The streamer queue is empty.</p>
            </div>
          ) : (
            <div className="mobile-queue-list">
              {queue.items.map((item, index) => {
                const md = item.metadata;
                const active = item.id != null && item.id === queue.play_id;
                const artUrl = md?.art_url ? absoluteArtworkUrl(md.art_url, ip) : "";
                return (
                  <button
                    className={`mobile-queue-row ${active ? "active" : ""}`}
                    data-tv-focus={television ? `queue/${item.id ?? index}` : undefined}
                    key={`${item.id ?? "queue"}-${index}`}
                    onClick={() => item.id != null && command({ queue_id: item.id })}
                  >
                    {artUrl ? (
                      <ArtworkImage
                        url={artUrl}
                        className="mobile-queue-art"
                        fallback={
                          <span className="mobile-queue-glyph">
                            <Disc3 size={17} />
                          </span>
                        }
                      />
                    ) : (
                      <span className="mobile-queue-glyph">
                        <Disc3 size={17} />
                      </span>
                    )}
                    <span className="mobile-queue-copy">
                      <strong>{md?.title || md?.name || `Track ${index + 1}`}</strong>
                      <small>{[md?.artist, md?.album].filter(Boolean).join(" · ") || ""}</small>
                    </span>
                    {active && <AudioLines size={17} />}
                  </button>
                );
              })}
            </div>
          )}
        </section>
      )}

      {page === "usb" && (
        <section
          ref={usbList}
          className={usbPath.length === 1 ? "mobile-list-page mobile-usb-home" : "mobile-list-page"}
          onScroll={(event) =>
            !usbNavigationPending.current &&
            usbScrollPositions.current.set(currentUsbPathKey, event.currentTarget.scrollTop)
          }
        >
          <div className="mobile-list-heading">
            {usbPath.length > 1 ? (
              <button className="mobile-back-button" onClick={() => void backUsb()}>
                <ArrowLeft size={18} /> Back
              </button>
            ) : (
              <span>{usbLibrary?.name || "USB drive on the streamer"}</span>
            )}
            <button
              className="mobile-icon small"
              aria-label="Refresh USB library"
              onClick={() => void loadUsbRoot()}
              disabled={usbLoading}
            >
              {usbLoading ? (
                <LoaderCircle className="mobile-spinner" size={16} />
              ) : (
                <RefreshCw size={16} />
              )}
            </button>
          </div>
          {usbPath.length > 1 && usbNodes.some(isAudioTrack) && (
            <button
              className="mobile-play-album"
              data-tv-start={television ? "" : undefined}
              data-tv-focus={television ? "usb-play-album" : undefined}
              onClick={() => void playAlbum()}
              disabled={!!playingUsbId}
            >
              {playingUsbId ? (
                <LoaderCircle className="mobile-spinner" size={17} />
              ) : (
                <Play size={17} fill="currentColor" />
              )}
              Play album
            </button>
          )}
          {usbError && <p className="mobile-inline-error">{usbError}</p>}
          {usbLoading && usbNodes.length === 0 ? (
            <div className="mobile-empty">
              <LoaderCircle className="mobile-spinner" size={24} />
              <p>Loading USB library…</p>
            </div>
          ) : usbNodes.length === 0 && !usbError ? (
            <div className="mobile-empty">
              <Library size={27} />
              <p>This USB folder is empty.</p>
            </div>
          ) : (
            <>
              {usbPath.length === 1 && <h2 className="mobile-usb-section-title">USB storage</h2>}
              <div className="mobile-usb-list">
                {usbNodes.map((node) => {
                  const sameName = usbFavorites.filter(
                    (favorite) =>
                      favorite.name.trim().toLocaleLowerCase() ===
                      node.title.trim().toLocaleLowerCase(),
                  );
                  const favorite =
                    usbFavorites.find((item) => item.id === node.id) ??
                    (sameName.length === 1 ? sameName[0] : undefined);
                  return (
                    <div className="mobile-usb-row" key={node.id}>
                      <button
                        className="mobile-usb-main"
                        data-tv-focus={television ? `usb-node/${node.id}` : undefined}
                        onClick={() =>
                          node.isContainer ? void openUsbFolder(node) : void playUsb(node)
                        }
                      >
                        {node.artUrl ? (
                          <ArtworkImage
                            url={node.artUrl}
                            className="mobile-usb-art"
                            fallback={
                              <span className="mobile-usb-glyph">
                                {node.isContainer ? (
                                  <FolderOpen size={18} />
                                ) : (
                                  <AudioLines size={18} />
                                )}
                              </span>
                            }
                          />
                        ) : (
                          <span className="mobile-usb-glyph">
                            {node.isContainer ? <FolderOpen size={18} /> : <AudioLines size={18} />}
                          </span>
                        )}
                        <span>
                          <strong>{node.title}</strong>
                          <small>
                            {node.isContainer
                              ? "Folder"
                              : [node.artist, node.album].filter(Boolean).join(" · ") || "Track"}
                          </small>
                        </span>
                      </button>
                      {isFavoriteArtistFolder(node) && (
                        <button
                          className={`mobile-favorite-toggle ${favorite ? "is-favorite" : ""}`}
                          data-tv-focus={television ? `usb-star/${node.id}` : undefined}
                          aria-label={`${favorite ? "Remove from" : "Add to"} Favorites: ${node.title}`}
                          aria-pressed={!!favorite}
                          onClick={() => toggleUsbFavorite(node)}
                        >
                          <Star size={18} fill={favorite ? "currentColor" : "none"} />
                        </button>
                      )}
                      {isAudioTrack(node) && (
                        <button
                          className="mobile-usb-play"
                          data-tv-focus={television ? `usb-play/${node.id}` : undefined}
                          aria-label={`Play ${node.title}`}
                          disabled={playingUsbId === node.id}
                          onClick={() => void playUsb(node)}
                        >
                          {playingUsbId === node.id ? (
                            <LoaderCircle className="mobile-spinner" size={18} />
                          ) : (
                            <Play size={18} />
                          )}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              {usbPath.length === 1 && (
                <section className="mobile-favorites-section" aria-label="Favorites">
                  <h2 className="mobile-usb-section-title">Favorites</h2>
                  {usbFavorites.length === 0 ? (
                    <p className="mobile-favorites-empty">
                      Star an artist folder to add a shortcut.
                    </p>
                  ) : (
                    <div className="mobile-usb-list">
                      {usbFavorites.map((favorite) => {
                        const available = usbFavoriteAvailability[favorite.id];
                        return (
                          <div
                            className={`mobile-usb-row mobile-favorite-row ${available === false ? "is-unavailable" : ""}`}
                            key={favorite.id}
                          >
                            <button
                              className="mobile-usb-main"
                              data-tv-focus={television ? `usb-favorite/${favorite.id}` : undefined}
                              disabled={available === false || usbLoading}
                              onClick={() => void openUsbFavorite(favorite)}
                            >
                              <span className="mobile-usb-glyph">
                                <FolderOpen size={18} />
                              </span>
                              <span>
                                <strong>{favorite.name}</strong>
                                <small>
                                  {available === false
                                    ? "Folder unavailable"
                                    : available === null
                                      ? "Checking folder…"
                                      : "Artist folder"}
                                </small>
                              </span>
                            </button>
                            <button
                              className="mobile-favorite-toggle is-favorite"
                              data-tv-focus={
                                television ? `usb-favorite-star/${favorite.id}` : undefined
                              }
                              aria-label={`Remove ${favorite.name} from Favorites`}
                              onClick={() => removeUsbFavorite(favorite.id)}
                            >
                              <Star size={18} fill="currentColor" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </section>
      )}

      <footer
        className={`mobile-status ${connected ? "is-connected" : ""}`}
        inert={tvArtworkActive || undefined}
      >
        <span className="mobile-status-dot" />
        <span>
          {connected
            ? `Connected · ${deviceName || ip}`
            : scanning
              ? "Searching for streamer…"
              : connecting
                ? "Connecting to streamer…"
                : error || discoveryMessage || (ip ? `Reconnecting · ${ip}` : "Not connected")}
        </span>
        {!connected && ip && (
          <button className="mobile-retry" aria-label="Reconnect now" onClick={() => open(ip)}>
            <RefreshCw size={16} />
          </button>
        )}
        {(connecting || scanning) && <LoaderCircle className="mobile-spinner" size={16} />}
      </footer>

      <nav className="mobile-nav" aria-label="Main navigation" inert={tvArtworkActive || undefined}>
        <button
          className={page === "now-playing" ? "active" : ""}
          data-tv-focus={television && page === "now-playing" ? "tab/playing" : undefined}
          onClick={() => setPage("now-playing")}
        >
          <Disc3 size={19} />
          <span>Playing</span>
        </button>
        <button
          className={page === "queue" ? "active" : ""}
          data-tv-focus={television && page === "now-playing" ? "tab/queue" : undefined}
          onClick={() => setPage("queue")}
        >
          <AudioLines size={19} />
          <span>Queue</span>
        </button>
        <button
          className={page === "presets" ? "active" : ""}
          data-tv-focus={television && page === "now-playing" ? "tab/presets" : undefined}
          onClick={() => setPage("presets")}
        >
          <Radio size={19} />
          <span>Presets</span>
        </button>
        <button
          className={page === "usb" ? "active" : ""}
          data-tv-focus={television && page === "now-playing" ? "tab/usb" : undefined}
          onClick={() => setPage("usb")}
        >
          <Library size={19} />
          <span>USB library</span>
        </button>
      </nav>
    </main>
  );
}
