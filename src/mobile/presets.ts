export interface DevicePreset {
  id: number | null;
  name: string | null;
  type: string | null;
  class: string | null;
  state: string | null;
  art_url: string | null;
  airable_radio_id: number | null;
  is_playing?: boolean | null;
}

export function parsePresets(payload: unknown): DevicePreset[] | null {
  let value = payload;
  for (let depth = 0; depth < 4; depth += 1) {
    if (Array.isArray(value)) return value as DevicePreset[];
    if (value == null || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.presets)) return record.presets as DevicePreset[];
    if (record.data !== undefined) value = record.data;
    else return null;
  }
  return null;
}

export async function loadPresets(host: string): Promise<DevicePreset[]> {
  const response = await fetch(`http://${host}/smoip/presets/list`, {
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`Preset list returned HTTP ${response.status}`);
  const rows = parsePresets(await response.json());
  if (!rows) throw new Error("The streamer returned an unrecognized preset list");
  return rows.filter((preset) => preset && preset.id != null);
}

async function updatePreset(host: string, path: string, body: unknown): Promise<void> {
  const response = await fetch(`http://${host}/smoip/presets/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`Preset update returned HTTP ${response.status}`);
}

export const movePreset = (host: string, from: number, to: number): Promise<void> =>
  updatePreset(host, "move", { from, to });

export const deletePreset = (host: string, preset: number): Promise<void> =>
  updatePreset(host, "delete", { preset });

export async function renamePreset(host: string, preset: number, name: string): Promise<void> {
  const response = await fetch(
    `http://${host}/smoip/presets/rename?preset=${preset}&name=${encodeURIComponent(name)}`,
    { signal: AbortSignal.timeout(8000) },
  );
  if (!response.ok) throw new Error(`Preset rename returned HTTP ${response.status}`);
}

export const isRadioPreset = (preset: DevicePreset): boolean =>
  preset.airable_radio_id != null || /radio/i.test(`${preset.type ?? ""} ${preset.class ?? ""}`);
