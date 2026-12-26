import { useEffect, useRef } from "react";
import { useSleepTimer } from "../../state/sleepTimer";

const fadeMs = 20_000;
const fadeStepMs = 500;

interface Sound {
  volume: number;
  paused: boolean;
  pause: () => void;
}

/** Lets the sound fade when the time is up and pauses the film. The volume is put back, so the next evening starts as usual. */
export function useSleep(video: () => Sound | null, volume: number, onSleep: () => void): void {
  const at = useSleepTimer((state) => state.at);
  const latest = useRef({ video, volume, onSleep });
  latest.current = { video, volume, onSleep };
  useEffect(() => {
    if (typeof at !== "number") return;
    let fading: ReturnType<typeof setInterval> | undefined;
    const restore = () => {
      const sound = latest.current.video();
      if (sound) sound.volume = latest.current.volume;
    };
    const begin = setTimeout(
      () => {
        fading = setInterval(() => {
          const left = at - Date.now();
          const sound = latest.current.video();
          if (left > 0 && sound && !sound.paused) {
            sound.volume = latest.current.volume * Math.min(1, left / fadeMs);
            return;
          }
          if (left > 0) return;
          clearInterval(fading);
          fading = undefined;
          const played = sound !== null && !sound.paused;
          sound?.pause();
          restore();
          useSleepTimer.getState().set(null);
          if (played) latest.current.onSleep();
        }, fadeStepMs);
      },
      Math.max(0, at - fadeMs - Date.now()),
    );
    return () => {
      clearTimeout(begin);
      if (fading === undefined) return;
      clearInterval(fading);
      restore();
    };
  }, [at]);
}
