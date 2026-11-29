import React from "react";
import ReactDOM from "react-dom/client";
import { Capacitor } from "@capacitor/core";
import "@fontsource-variable/instrument-sans";
import "@fontsource-variable/fraunces";
import "../renderer/src/styles.css";
import "./mobile.css";
import { MobileApp } from "./MobileApp";
import { axnMedia } from "./media";

async function start(): Promise<void> {
  const formFactor = Capacitor.isNativePlatform()
    ? await axnMedia.getFormFactor().catch(() => null)
    : null;
  const television = !!formFactor?.television;
  if (television) await import("./tv.css");

  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <MobileApp television={television} />
    </React.StrictMode>,
  );
}

void start();
