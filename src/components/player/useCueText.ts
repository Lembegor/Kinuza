import { useEffect, useRef, useState } from "react";
import { activeCueText, type Cue } from "../../lib/subtitles";

/** A seek or a pause is noticed no later than this; between them the next cue sets the time to wake. */
const lookAgainMs = 250;
const shortestWaitMs = 8;

/** The text on the screen now. It wakes when a line begins or ends instead of on every frame of the display. */
export function useCueText(cues: Cue[], delay: number, clock: () => number, rate: number): string {
  const [text, setText] = useState("");
  const now = useRef(clock);
  now.current = clock;
  useEffect(() => {
    if (cues.length === 0) {
      setText("");
      return;
    }
    const edges = [...new Set(cues.flatMap((cue) => [cue.start, cue.end]))].sort((a, b) => a - b);
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      const time = now.current() - delay;
      setText(activeCueText(cues, time));
      let low = 0;
      let high = edges.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (edges[middle] <= time) low = middle + 1;
        else high = middle;
      }
      const wait = low < edges.length ? ((edges[low] - time) * 1000) / Math.max(0.1, rate) : lookAgainMs;
      timer = setTimeout(update, Math.min(lookAgainMs, Math.max(shortestWaitMs, wait)));
    };
    update();
    return () => clearTimeout(timer);
  }, [cues, delay, rate]);
  return text;
}
