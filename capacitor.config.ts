import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "app.tastytunes.mobile",
  appName: "TastyTunes",
  webDir: "www",
  android: {
    allowMixedContent: true,
    backgroundColor: "#141311",
  },
  plugins: {
    CapacitorHttp: {
      enabled: true,
    },
  },
};

export default config;
