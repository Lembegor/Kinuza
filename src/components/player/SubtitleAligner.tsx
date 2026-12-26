import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { formatClock } from "../../lib/format";
import { useT } from "../../lib/i18n";
import type { Cue } from "../../lib/subtitles";
import { filmTimeOf, scaleBetween, subtitleRates, timingForRate, timingFromAnchors, writtenTimeOf, type SubtitleTiming, type TimingAnchor } from "../../lib/subtitleTiming";

const linesBefore = 6;
const linesAfter = 14;
const refreshMs = 500;

/** Subtitles set by ear: the viewer taps the line they hear. A second tap much later in the film also corrects the speed. */
export function SubtitleAligner({
  cues,
  timing,
  time,
  filmFps,
  onTiming,
  onClose,
}: {
  cues: Cue[];
  timing: SubtitleTiming;
  time: () => number;
  filmFps: number;
  onTiming: (timing: SubtitleTiming) => void;
  onClose: () => void;
}) {
  const { t, locale } = useT();
  const [now, setNow] = useState(time);
  const first = useRef<TimingAnchor | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const [marked, setMarked] = useState<number | null>(null);
  const clock = useRef(time);
  clock.current = time;
  useEffect(() => {
    const timer = setInterval(() => setNow(clock.current()), refreshMs);
    return () => clearInterval(timer);
  }, []);

  const nearest = useMemo(() => {
    const written = writtenTimeOf(timing, now);
    const index = cues.findIndex((cue) => cue.end >= written);
    return index < 0 ? cues.length - 1 : index;
  }, [cues, timing, now]);
  // The list stands still under the finger and moves on only with the film.
  const [from, setFrom] = useState(() => Math.max(0, nearest - linesBefore));
  useEffect(() => {
    if (nearest < from + 2 || nearest > from + linesBefore + 6) setFrom(Math.max(0, nearest - linesBefore));
  }, [nearest, from]);
  useEffect(() => {
    list.current?.querySelector(".is-now")?.scrollIntoView({ block: "center" });
  }, [from]);

  const mark = (index: number) => {
    const anchor = { written: cues[index].start, film: clock.current() };
    onTiming(timingFromAnchors(timing, first.current, anchor));
    first.current ??= anchor;
    setMarked(index);
  };

  return (
    <div className="player__panel player__aligner" role="dialog" aria-label={t("player.align.title")}>
      <div className="player__panel-head">
        <div>
          <strong>{t("player.align.title")}</strong>
          <p>{t(marked === null ? "player.align.hint" : "player.align.again")}</p>
        </div>
        <button className="icon-button" aria-label={t("common.close")} onClick={onClose}>
          <X size={18} />
        </button>
      </div>
      <div className="player__panel-languages">
        <span>{t("player.align.rate")}</span>
        <button className={`chip ${timing.scale === 1 ? "is-active" : ""}`} onClick={() => onTiming(timingForRate(timing, null, filmFps, clock.current()))}>
          {t("player.align.rate.same")}
        </button>
        {subtitleRates
          .filter((rate) => scaleBetween(rate, filmFps || 24) !== 1)
          .map((rate) => (
            <button
              key={rate}
              className={`chip ${Math.abs(timing.scale - scaleBetween(rate, filmFps || 24)) < 1e-6 ? "is-active" : ""}`}
              onClick={() => onTiming(timingForRate(timing, rate, filmFps || 24, clock.current()))}
            >
              {rate.toLocaleString(locale, { maximumFractionDigits: 3 })}
            </button>
          ))}
      </div>
      <div className="player__panel-list" ref={list}>
        {cues.slice(from, from + linesBefore + linesAfter).map((cue, offset) => {
          const index = from + offset;
          return (
            <button
              key={index}
              className={`player__panel-item player__aligner-line ${index === nearest ? "is-now" : ""} ${index === marked ? "is-chosen" : ""}`}
              onClick={() => mark(index)}
            >
              <small>{formatClock(Math.max(0, filmTimeOf(timing, cue.start)))}</small>
              <span>{cue.text}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
