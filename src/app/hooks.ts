import { useEffect, useState } from "react";
import { platform } from "../platform";

/** Current Unix time in seconds, refreshed on every second boundary. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    let timer: number;
    const tick = () => {
      setNow(Date.now() / 1000);
      timer = window.setTimeout(tick, 1000 - (Date.now() % 1000));
    };
    timer = window.setTimeout(tick, 1000 - (Date.now() % 1000));
    return () => window.clearTimeout(timer);
  }, []);
  return now;
}

/** True while the screen is recorded or mirrored (iOS). */
export function useScreenCaptured(): boolean {
  const [captured, setCaptured] = useState(false);
  useEffect(() => platform.onScreenCaptureChange(setCaptured), []);
  return captured;
}
