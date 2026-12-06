export type PlaybackIntent = "play" | "pause";
export type PlaybackVerb = PlaybackIntent | "toggle";
export type PlaybackKind = "radio" | "tidal-connect" | "usb-library" | "other" | "unknown";
export type PlaybackSnapshot = {
  state?: string | null;
  power?: string | null;
  kind: PlaybackKind;
  controls?: string[] | null;
};

export function playbackKind(...sources: Array<string | null | undefined>): PlaybackKind {
  const value = sources.filter(Boolean).join(" ");
  if (/tidal/i.test(value)) return "tidal-connect";
  if (/\b(?:usb|upnp|music library|local music|media[_ ]player)\b/i.test(value))
    return "usb-library";
  if (/\b(?:ir|radio)\b/i.test(value)) return "radio";
  return value ? "other" : "unknown";
}

export function playbackVerb(intent: PlaybackIntent, snapshot: PlaybackSnapshot): PlaybackVerb {
  const { state, controls, kind } = snapshot;
  if (intent === "play" && kind === "radio" && (state === "stop" || state === "ready"))
    return "play";
  if (controls?.includes(intent)) return intent;
  if (controls?.includes("play_pause")) return "toggle";
  // Preserve the proven toggle for active sources that omit their controls.
  return state === "play" || state === "pause" ? "toggle" : intent;
}

type PlaybackEvent =
  | { event: "sent"; verb: PlaybackVerb }
  | { event: "wake"; result: "requested" | "confirmed" | "timed-out" };
export type PlaybackResult = "confirmed" | "timed-out" | "disconnected";

export async function requestPlayback(
  intent: PlaybackIntent,
  transport: {
    read: () => PlaybackSnapshot | null;
    send: (path: string, params: Record<string, string>) => boolean;
    report: (event: PlaybackEvent) => void;
  },
): Promise<PlaybackResult> {
  const { read, send, report } = transport;
  const waitFor = async (
    matches: (snapshot: PlaybackSnapshot) => boolean,
    timeoutMs: number,
  ): Promise<PlaybackSnapshot | null> => {
    const deadline = performance.now() + timeoutMs;
    let current = read();
    while (current && !matches(current) && performance.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
      current = read();
    }
    return current;
  };
  const finished = (snapshot: PlaybackSnapshot): boolean =>
    intent === "play"
      ? snapshot.state === "play"
      : snapshot.state === "pause" || snapshot.state === "stop" || snapshot.state === "ready";

  let current = read();
  if (!current) return "disconnected";
  // A socket can open before the power and transport snapshots arrive.
  if (!current.power || !current.state) {
    current = await waitFor((snapshot) => !!snapshot.power && !!snapshot.state, 1200);
    if (!current) return "disconnected";
  }

  const wake = intent === "play" && (current.power === "NETWORK" || current.power === "ECO_MODE");
  const radioBeforeWake = current.kind === "radio";
  if (wake) {
    report({ event: "wake", result: "requested" });
    if (!send("/system/power", { power: "ON" })) return "disconnected";
    current = await waitFor((snapshot) => snapshot.power === "ON", 8000);
    if (!current) return "disconnected";
    if (current.power !== "ON") {
      report({ event: "wake", result: "timed-out" });
      return "timed-out";
    }
    report({ event: "wake", result: "confirmed" });
    // The streamer may restore its radio session without a transport command.
    current = await waitFor(finished, 2500);
    if (!current) return "disconnected";
  }

  if (finished(current)) return "confirmed";
  if (intent === "play" && (current.state === "connecting" || current.state === "buffering")) {
    current = await waitFor(
      (snapshot) => snapshot.state !== "connecting" && snapshot.state !== "buffering",
      8000,
    );
    if (!current) return "disconnected";
    if (finished(current)) return "confirmed";
    if (current.state === "connecting" || current.state === "buffering") return "timed-out";
  }
  const resumingRadio =
    wake && (current.kind === "radio" || (current.kind === "unknown" && radioBeforeWake));
  const verb = resumingRadio ? "play" : playbackVerb(intent, current);
  if (!send("/zone/play_control", { action: verb })) return "disconnected";
  report({ event: "sent", verb });
  current = await waitFor(finished, 8000);
  if (!current) return "disconnected";
  return finished(current) ? "confirmed" : "timed-out";
}
