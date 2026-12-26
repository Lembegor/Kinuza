import type { Cue } from "./subtitles";

/** `film time = subtitle time * scale + shift`: how a subtitle made for another copy of the film fits this one. */
export interface SubtitleTiming {
  scale: number;
  shift: number;
}

export interface TimeRange {
  start: number;
  end: number;
}

export const asWritten: SubtitleTiming = { scale: 1, shift: 0 };

const frameRates = [24000 / 1001, 24, 25];
const nearRate = 0.012;
const leastAnchorsApartSeconds = 240;
const allowedDrift = 0.1;
/** Lines that are only sounds in brackets or songs say nothing about when somebody speaks. */
const soundOnly = /^[[(♪#].*[\])♪#]$/s;

export function isAsWritten(timing: SubtitleTiming): boolean {
  return timing.scale === 1 && timing.shift === 0;
}

export function filmTimeOf(timing: SubtitleTiming, seconds: number): number {
  return seconds * timing.scale + timing.shift;
}

export function writtenTimeOf(timing: SubtitleTiming, seconds: number): number {
  return (seconds - timing.shift) / timing.scale;
}

function knownRate(fps: number): number | null {
  const near = frameRates.map((rate) => ({ rate, off: Math.abs(rate - fps) })).sort((a, b) => a.off - b.off)[0];
  return near.off <= nearRate ? near.rate : null;
}

/**
 * The speed two frame rates speak for; 1 when either is unknown or they are the same. 23.976 and 24 count as the same: films
 * labelled either way mostly run equally long, and where they do not, the sound tells.
 */
export function scaleBetween(subtitleFps: number, filmFps: number): number {
  const [made, played] = [knownRate(subtitleFps), knownRate(filmFps)];
  return made && played && Math.abs(made / played - 1) > 0.002 ? made / played : 1;
}

/** What to start with before anything was heard: the speed of the frame rates, if the lines still end within the film. */
export function likelyTiming(cues: Cue[], subtitleFps: number, filmFps: number, filmSeconds: number): SubtitleTiming {
  const scale = scaleBetween(subtitleFps, filmFps);
  const last = cues.reduce((end, cue) => Math.max(end, cue.end), 0);
  return scale !== 1 && filmSeconds > 0 && last * scale <= filmSeconds + 5 ? { scale, shift: 0 } : asWritten;
}

/** Whether a subtitle was made for the film's frame rate, give or take 23.976 for 24; null when one of them is unknown. */
export function sameRate(subtitleFps: number, filmFps: number): boolean | null {
  const [made, played] = [knownRate(subtitleFps), knownRate(filmFps)];
  return made && played ? Math.abs(made / played - 1) < 0.002 : null;
}

/** The timing for a subtitle made for `fps`, with the line at `film` staying where it is. */
export function timingForRate(current: SubtitleTiming, fps: number | null, filmFps: number, film: number): SubtitleTiming {
  const scale = fps === null ? 1 : fps / (knownRate(filmFps) ?? 24);
  return { scale, shift: film - writtenTimeOf(current, film) * scale };
}

export const subtitleRates = frameRates;

function pad(value: number, length = 2): string {
  return String(value).padStart(length, "0");
}

function clock(seconds: number, digits: 2 | 3, mark: "," | ".", shortHours: boolean): string {
  const units = 10 ** digits;
  const total = Math.max(0, Math.round(seconds * units));
  const whole = Math.floor(total / units);
  const hours = Math.floor(whole / 3600);
  return `${shortHours ? hours : pad(hours)}:${pad(Math.floor(whole / 60) % 60)}:${pad(whole % 60)}${mark}${pad(total % units, digits)}`;
}

function secondsOf(text: string): number {
  const match = /(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})/.exec(text);
  if (!match) return Number.NaN;
  const [, hours = "0", minutes, seconds, fraction] = match;
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds) + Number(fraction.padEnd(3, "0")) / 1000;
}

/** The same subtitle file with its times moved. Lines that would end before the film begins are left at its very start. */
export function retimeSubtitles(text: string, timing: SubtitleTiming): string {
  if (isAsWritten(timing)) return text;
  const lines = text.split("\n");
  if (/^\[script info\]/im.test(text)) {
    let fields: string[] = [];
    return lines
      .map((line) => {
        if (/^Format:/i.test(line) && /\bText\s*$/i.test(line.trimEnd())) fields = line.slice(line.indexOf(":") + 1).split(",").map((field) => field.trim().toLowerCase());
        const head = /^(Dialogue|Comment):\s*/i.exec(line)?.[0];
        if (!head || fields.length === 0) return line;
        const values = line.slice(head.length).split(",");
        for (const name of ["start", "end"]) {
          const index = fields.indexOf(name);
          const time = index >= 0 ? secondsOf(values[index] ?? "") : Number.NaN;
          if (Number.isFinite(time)) values[index] = clock(filmTimeOf(timing, time), 2, ".", true);
        }
        return head + values.join(",");
      })
      .join("\n");
  }
  return lines
    .map((line) => {
      if (!line.includes("-->")) return line;
      return line.replace(/(?:\d+:)?\d{1,2}:\d{1,2}([.,])\d{1,3}/g, (found, mark: "," | ".") => clock(filmTimeOf(timing, secondsOf(found)), 3, mark, false));
    })
    .join("\n");
}

/** What the core needs to know of each line to find it in the sound. */
export function spokenLines(cues: Cue[]): { start: number; end: number; letters: number }[] {
  return cues
    .map((cue) => ({ start: cue.start, end: cue.end, text: cue.text.replace(/\s+/g, " ").trim() }))
    .filter((cue) => cue.text && !soundOnly.test(cue.text))
    .map((cue) => ({ start: cue.start, end: cue.end, letters: cue.text.length }));
}

export function addRanges(known: TimeRange[], fresh: TimeRange[]): TimeRange[] {
  const joined: TimeRange[] = [];
  for (const range of [...known, ...fresh].filter((item) => item.end > item.start).sort((a, b) => a.start - b.start)) {
    const last = joined[joined.length - 1];
    if (last && range.start <= last.end + 0.5) last.end = Math.max(last.end, range.end);
    else joined.push({ ...range });
  }
  return joined;
}

export function secondsIn(ranges: TimeRange[]): number {
  return ranges.reduce((sum, range) => sum + range.end - range.start, 0);
}

export interface TimingAnchor {
  written: number;
  film: number;
}

/**
 * The timing that puts a line where the viewer heard it. A second line far from the first also tells the speed; one close
 * by only corrects the shift, since a late tap would turn into a wrong speed.
 */
export function timingFromAnchors(current: SubtitleTiming, first: TimingAnchor | null, last: TimingAnchor): SubtitleTiming {
  if (first && Math.abs(last.film - first.film) >= leastAnchorsApartSeconds) {
    const heard = (last.film - first.film) / (last.written - first.written);
    if (Number.isFinite(heard) && Math.abs(heard - 1) <= allowedDrift) {
      const scale = likelyScale(heard, Math.abs(last.film - first.film));
      return { scale, shift: last.film - last.written * scale };
    }
  }
  return { scale: current.scale, shift: last.film - last.written * current.scale };
}

/** Fingers are a few tenths of a second off, so a speed that close to a usual one is taken for it. */
function likelyScale(heard: number, apart: number): number {
  const usual = frameRates.flatMap((made) => frameRates.map((played) => made / played));
  const near = usual.map((scale) => ({ scale, off: Math.abs(scale - heard) })).sort((a, b) => a.off - b.off)[0];
  return near.off * apart <= 0.8 ? near.scale : heard;
}
