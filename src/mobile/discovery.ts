import { registerPlugin } from "@capacitor/core";

export interface DiscoveredStreamer {
  host: string;
  name: string;
  model: string;
  udn: string;
}

interface AxnDiscoveryPlugin {
  discover(): Promise<{ devices: DiscoveredStreamer[] }>;
}

export const axnDiscovery = registerPlugin<AxnDiscoveryPlugin>("AxnDiscovery");
