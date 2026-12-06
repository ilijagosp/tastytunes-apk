import { afterEach, describe, expect, it, vi } from "vitest";
import { playbackKind, requestPlayback, type PlaybackSnapshot } from "./playback";

afterEach(() => vi.useRealTimers());

it.each(["MEDIA_PLAYER", "Media Player"])("recognizes %s as USB library playback", (source) => {
  expect(playbackKind(source, "punnet")).toBe("usb-library");
});

describe("Android playback requests", () => {
  function streamer(initial: PlaybackSnapshot) {
    let snapshot: PlaybackSnapshot | null = initial;
    const transport = {
      read: () => snapshot,
      send: vi.fn(() => true),
      report: vi.fn(),
    };
    return {
      transport,
      update: (next: Partial<PlaybackSnapshot>) => {
        if (snapshot) snapshot = { ...snapshot, ...next };
      },
      disconnect: () => {
        snapshot = null;
      },
    };
  }

  it("explicitly starts a stopped radio even if its previous controls offered a toggle", async () => {
    vi.useFakeTimers();
    const player = streamer({
      state: "stop",
      power: "ON",
      kind: playbackKind("IR"),
      controls: ["play_pause"],
    });
    const request = requestPlayback("play", player.transport);
    expect(player.transport.send).toHaveBeenCalledExactlyOnceWith("/zone/play_control", {
      action: "play",
    });
    player.update({ state: "play" });
    await vi.advanceTimersByTimeAsync(100);
    await expect(request).resolves.toBe("confirmed");
  });

  it("keeps toggle for a paused radio that advertises toggle only", async () => {
    vi.useFakeTimers();
    const player = streamer({
      state: "pause",
      power: "ON",
      kind: "radio",
      controls: ["play_pause"],
    });
    const request = requestPlayback("play", player.transport);
    expect(player.transport.send).toHaveBeenCalledExactlyOnceWith("/zone/play_control", {
      action: "toggle",
    });
    player.update({ state: "play" });
    await vi.advanceTimersByTimeAsync(100);
    await expect(request).resolves.toBe("confirmed");
  });

  it("wakes a standby radio before sending Play", async () => {
    vi.useFakeTimers();
    const player = streamer({ state: "ready", power: "NETWORK", kind: "radio" });
    const request = requestPlayback("play", player.transport);
    expect(player.transport.send).toHaveBeenCalledExactlyOnceWith("/system/power", { power: "ON" });
    player.update({ power: "ON", state: "pause", controls: ["play_pause"] });
    await vi.advanceTimersByTimeAsync(2600);
    expect(player.transport.send).toHaveBeenNthCalledWith(2, "/zone/play_control", {
      action: "play",
    });
    player.update({ state: "play" });
    await vi.advanceTimersByTimeAsync(100);
    await expect(request).resolves.toBe("confirmed");
  });

  it("leaves a radio session alone if wake already brought it back", async () => {
    vi.useFakeTimers();
    const player = streamer({ state: "ready", power: "NETWORK", kind: "radio" });
    const request = requestPlayback("play", player.transport);
    player.update({ power: "ON", state: "play" });
    await vi.advanceTimersByTimeAsync(100);
    await expect(request).resolves.toBe("confirmed");
    expect(player.transport.send).toHaveBeenCalledTimes(1);
  });

  it("reports a lost connection without replaying a toggle", async () => {
    vi.useFakeTimers();
    const player = streamer({
      state: "play",
      power: "ON",
      kind: "tidal-connect",
      controls: ["play_pause"],
    });
    const request = requestPlayback("pause", player.transport);
    player.disconnect();
    await vi.advanceTimersByTimeAsync(100);
    await expect(request).resolves.toBe("disconnected");
    expect(player.transport.send).toHaveBeenCalledExactlyOnceWith("/zone/play_control", {
      action: "toggle",
    });
  });
});
