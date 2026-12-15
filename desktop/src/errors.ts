import type { DesktopErrorCode } from "./bridge.js";

/** A failure reported to the renderer with its code. */
export class DesktopFailure extends Error {
  constructor(
    message: string,
    readonly code: DesktopErrorCode,
  ) {
    super(message);
  }
}
