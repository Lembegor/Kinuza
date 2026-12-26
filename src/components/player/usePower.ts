import { useEffect, useState } from "react";

interface Battery extends EventTarget {
  charging: boolean;
}

/** Whether the computer or the tablet runs on its battery; false where the system does not say. */
export function useOnBattery(): boolean {
  const [onBattery, setOnBattery] = useState(false);
  useEffect(() => {
    const ask = (navigator as Navigator & { getBattery?: () => Promise<Battery> }).getBattery;
    if (!ask) return;
    let battery: Battery | null = null;
    let gone = false;
    const read = () => battery && setOnBattery(!battery.charging);
    void ask.call(navigator).then(
      (found) => {
        if (gone) return;
        battery = found;
        battery.addEventListener("chargingchange", read);
        read();
      },
      () => undefined,
    );
    return () => {
      gone = true;
      battery?.removeEventListener("chargingchange", read);
    };
  }, []);
  return onBattery;
}

/** Android's scale: 0 is cool, 2 is when it begins to hold the processor back, 3 when the viewer notices it. */
const hotFrom = 2;
const coolsForMs = 3 * 60_000;
export const heatEvent = "kinuza-heat";

let lastHeat = 0;
if (typeof window !== "undefined") {
  window.addEventListener(heatEvent, (event) => {
    lastHeat = Number((event as CustomEvent<number>).detail) || 0;
  });
}

/** True from the moment a tablet gets hot until it has been cool for a while, so that the picture does not go back and forth. */
export function useHot(): boolean {
  const [hot, setHot] = useState(lastHeat >= hotFrom);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      clearTimeout(timer);
      timer = undefined;
      if (lastHeat >= hotFrom) setHot(true);
      else timer = setTimeout(() => setHot(false), coolsForMs);
    };
    // Registered after the listener above, so the level is the new one by now.
    window.addEventListener(heatEvent, read);
    return () => {
      window.removeEventListener(heatEvent, read);
      clearTimeout(timer);
    };
  }, []);
  return hot;
}
