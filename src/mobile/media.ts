import { registerPlugin } from "@capacitor/core";

type DiagnosticField = "connection" | "resync" | "playback" | "control" | "wake" | "artwork";
export type OnlineArtworkSource = "online-cover" | "online-artist";

interface AxnMediaPlugin {
  getFormFactor(): Promise<{ television: boolean }>;
  connect(options: { host: string }): Promise<{ notificationPermission: boolean }>;
  loadArtwork(options: { url: string }): Promise<{ dataUrl: string }>;
  lookupArtwork(options: {
    artist: string;
    album: string;
    title: string;
    station: string;
    radio: boolean;
    forceRefresh?: boolean;
  }): Promise<{
    url: string;
    artist?: string;
    title?: string;
    album?: string;
    source?: OnlineArtworkSource;
  }>;
  getNotificationArtwork(options: {
    artist: string;
    album: string;
    title: string;
    radio: boolean;
  }): Promise<{ url: string; dataUrl?: string; source?: OnlineArtworkSource }>;
  updateNotificationArtwork(options: {
    url: string;
    artist: string;
    album: string;
    title: string;
  }): Promise<void>;
  minimize(): Promise<void>;
  recordDiagnostic(options: {
    field: DiagnosticField;
    value: string;
    elapsedMs?: number;
  }): Promise<void>;
  noteStreamerFirmware(options: { firmware_version?: unknown; versions?: unknown }): Promise<void>;
  getDiagnostics(): Promise<{ report: string }>;
  exportDiagnostics(options: { copy: boolean }): Promise<void>;
}

export const axnMedia = registerPlugin<AxnMediaPlugin>("AxnMedia");

export function recordDiagnostic(field: DiagnosticField, value: string, elapsedMs?: number): void {
  void axnMedia.recordDiagnostic({ field, value, elapsedMs }).catch(() => undefined);
}

export function diagnosticPlayerState(state?: string | null): string {
  return state && /^(play|pause|stop|ready|not_ready|no_signal|buffering|connecting)$/.test(state)
    ? state
    : "unknown";
}
