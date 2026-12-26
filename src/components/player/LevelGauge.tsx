import { useImperativeHandle, useRef, useState, type Ref } from "react";
import { Sun, Volume1, Volume2, VolumeX } from "lucide-react";
import { backend } from "../../lib/backend";
import { useT } from "../../lib/i18n";

export type LevelKind = "brightness" | "volume";

const lingerMs = 700;

interface Swipe {
  kind: LevelKind;
  /** What the gauge shows; null until the tablet has said where it starts. */
  level: number | null;
  sent: number;
  /** What the finger did before that answer. */
  early: number;
  busy: boolean;
}

export interface LevelGaugeHandle {
  start: (kind: LevelKind) => void;
  move: (change: number) => void;
  end: () => void;
}

const within = (level: number) => Math.min(1, Math.max(0, level));

/**
 * The volume or the brightness under a swiping finger. The gauge follows the finger at once and the tablet follows the
 * gauge, one call at a time. It keeps its own state, so a swipe does not draw the whole player again on every step.
 */
export function LevelGauge({ ref }: { ref: Ref<LevelGaugeHandle> }) {
  const { t } = useT();
  const [shown, setShown] = useState<{ kind: LevelKind; level: number } | null>(null);
  const [leaving, setLeaving] = useState(false);
  const swipe = useRef<Swipe | null>(null);
  const linger = useRef<ReturnType<typeof setTimeout>>(undefined);

  useImperativeHandle(ref, () => {
    const send = (current: Swipe) => {
      if (current.busy || current.level === null || current.level === current.sent) return;
      const change = current.level - current.sent;
      current.sent = current.level;
      current.busy = true;
      void backend
        .deviceAdjust(current.kind, change)
        .catch(() => undefined)
        .finally(() => {
          current.busy = false;
          send(current);
        });
    };
    const follow = (current: Swipe, from: number, change: number) => {
      current.level = within(from + change);
      setShown({ kind: current.kind, level: current.level });
      send(current);
    };
    return {
      start(kind) {
        clearTimeout(linger.current);
        setLeaving(false);
        setShown((before) => (before?.kind === kind ? before : null));
        const current: Swipe = { kind, level: null, sent: 0, early: 0, busy: false };
        swipe.current = current;
        void backend
          .deviceAdjust(kind, 0)
          .then((level) => {
            if (level === null) return;
            current.sent = level;
            follow(current, level, current.early);
          })
          .catch(() => undefined);
      },
      move(change) {
        const current = swipe.current;
        if (!current) return;
        if (current.level === null) current.early += change;
        else follow(current, current.level, change);
      },
      end() {
        swipe.current = null;
        clearTimeout(linger.current);
        linger.current = setTimeout(() => setLeaving(true), lingerMs);
      },
    };
  }, []);

  if (!shown) return null;
  const percent = Math.round(shown.level * 100);
  const Icon = shown.kind === "brightness" ? Sun : percent === 0 ? VolumeX : percent < 50 ? Volume1 : Volume2;
  return (
    <div
      className={`player__level ${leaving ? "is-leaving" : ""}`}
      role="status"
      aria-label={t(shown.kind === "volume" ? "player.hint.volume" : "player.hint.brightness", { percent })}
      onAnimationEnd={() => {
        if (leaving) setShown(null);
      }}
    >
      <Icon size={20} />
      <span className="player__level-track">
        <i style={{ transform: `scaleX(${shown.level})` }} />
      </span>
      <strong>{percent}</strong>
    </div>
  );
}
