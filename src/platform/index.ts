import { Capacitor } from "@capacitor/core";
import { nativePlatform } from "./native";
import type { Platform } from "./types";
import { webPlatform } from "./web";

export const platform: Platform = Capacitor.isNativePlatform() ? nativePlatform : webPlatform;

export * from "./types";
