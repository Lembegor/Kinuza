import { useCallback, useEffect, useRef, useState } from "react";
import { backend } from "../../lib/backend";
import { addRanges, secondsIn, type SubtitleTiming, type TimeRange } from "../../lib/subtitleTiming";

/** `unsure`: the sound and the lines do not agree. `short`: too little of the film is here to say anything yet. */
export type SyncState = "idle" | "listening" | "short" | "unsure" | "fitted";

const firstTryMs = 1500;
const lookAgainMs = 30_000;
/** So much more of the film has to arrive before the same question is asked again. */
const freshSeconds = 240;
const triesAtMost = 12;

interface Job {
  /** Names the subtitle and the file it is fitted to; a new name starts over. */
  key: string;
  infoHash: string;
  fileIndex: number;
  track: number;
  lines: { start: number; end: number; letters: number }[];
  expected: number;
}

interface Options {
  job: Job | null;
  /** Whether to start by itself; the button in the menu always may. */
  automatic: boolean;
  filmSeconds: () => number;
  /** The whole film is on the disk. */
  complete: boolean;
  buffered: TimeRange[];
  /** `sure` is false while only one part of the film could be heard, which leaves the speed open. */
  onFit: (timing: SubtitleTiming, byHand: boolean, sure: boolean) => void;
  onGiveUp: (state: "short" | "unsure", byHand: boolean) => void;
}

/**
 * Fits a subtitle from outside the film to its sound. It listens once the subtitle is chosen and, when only one place of the
 * film could be heard, again after more of it has arrived: only places far apart tell the speed.
 */
export function useSubtitleSync(options: Options): { state: SyncState; run: () => void } {
  const latest = useRef(options);
  latest.current = options;
  const { job, automatic, complete, buffered } = options;
  const [state, setState] = useState<SyncState>("idle");
  const here = useRef<{ film: string; ranges: TimeRange[] }>({ film: "", ranges: [] });
  const heard = useRef({ key: "", seconds: 0, tries: 0, settled: false, busy: false });

  const film = job ? `${job.infoHash}:${job.fileIndex}` : "";
  if (here.current.film !== film) here.current = { film, ranges: [] };
  useEffect(() => {
    if (film) here.current.ranges = addRanges(here.current.ranges, buffered);
  }, [film, buffered]);

  const listenAgain = useRef<(byHand: boolean) => Promise<void>>(async () => undefined);
  const listen = useCallback(async (byHand: boolean) => {
    const { job: asked, complete: whole, filmSeconds } = latest.current;
    const length = filmSeconds();
    if (!asked || !(length > 0) || heard.current.busy) return;
    const available = whole ? [{ start: 0, end: length }] : here.current.ranges;
    heard.current.busy = true;
    heard.current.tries += 1;
    heard.current.seconds = secondsIn(available);
    if (byHand) setState("listening");
    else setState((before) => (before === "fitted" ? before : "listening"));
    const current = () => latest.current.job?.key === asked.key;
    try {
      const fit = await backend.subtitleSync({
        target: { infoHash: asked.infoHash, fileIndex: asked.fileIndex },
        track: asked.track,
        filmSeconds: length,
        cues: asked.lines,
        available,
        expected: asked.expected,
      });
      if (!current()) return;
      heard.current.settled = fit.wide;
      setState("fitted");
      latest.current.onFit({ scale: fit.scale, shift: Math.round(fit.shift * 100) / 100 }, byHand, fit.wide);
    } catch (error) {
      if (!current()) return;
      const outcome = String(error).includes("sync_too_little") ? "short" : "unsure";
      if (outcome === "unsure" && whole) heard.current.settled = true;
      setState((before) => (before === "listening" || byHand ? outcome : before));
      if (byHand || heard.current.settled) latest.current.onGiveUp(outcome, byHand);
    } finally {
      heard.current.busy = false;
      // Another subtitle was chosen meanwhile and has been waiting for this one.
      if (!current() && latest.current.job && latest.current.automatic) void listenAgain.current(false);
    }
  }, []);

  listenAgain.current = listen;

  const key = job?.key ?? "";
  useEffect(() => {
    heard.current = { key, seconds: 0, tries: 0, settled: false, busy: heard.current.busy };
    setState("idle");
    if (!key || !automatic) return;
    const first = setTimeout(() => void listen(false), firstTryMs);
    const timer = setInterval(() => {
      const past = heard.current;
      if (past.settled || past.busy || past.tries >= triesAtMost) return;
      if (complete || secondsIn(here.current.ranges) - past.seconds >= freshSeconds || past.tries === 0) void listen(false);
    }, lookAgainMs);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [key, automatic, complete, listen]);

  return { state, run: useCallback(() => void listen(true), [listen]) };
}
