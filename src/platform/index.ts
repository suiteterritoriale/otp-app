import { Capacitor } from "@capacitor/core";
import { createDesktopPlatform } from "./desktop";
import { nativePlatform } from "./native";
import type { Platform } from "./types";
import { webPlatform } from "./web";

export const platform: Platform = window.lstDesktop
  ? createDesktopPlatform(window.lstDesktop)
  : Capacitor.isNativePlatform()
    ? nativePlatform
    : webPlatform;

export * from "./types";
