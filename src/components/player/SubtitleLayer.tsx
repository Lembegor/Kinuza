import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { GripHorizontal } from "lucide-react";
import { dragged, type DualLayout, type LineBox, type SubtitleEdge, type SubtitleSlot } from "../../lib/dualSubtitles";
import { useT } from "../../lib/i18n";
import type { SubtitleBackground } from "../../state/settings";

export interface LineLook {
  scale: number;
  color: string;
  font: string;
  background: SubtitleBackground;
}

/** Two subtitles over the film. They stand in stacks at the edges, so however long a line gets, it never covers the other. */
export function SubtitleLayer({
  main,
  second,
  mainDrawn,
  looks,
  layout,
  editing,
  onLayout,
}: {
  main: string;
  second: string;
  /** False when the player itself draws the main line, so there is nothing of it to move here. */
  mainDrawn: boolean;
  looks: Record<SubtitleSlot, LineLook>;
  layout: DualLayout;
  editing: boolean;
  onLayout: (layout: DualLayout) => void;
}) {
  const { t } = useT();
  const layer = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<DualLayout | null>(null);
  const drag = useRef<{ slot: SubtitleSlot; pointer: number; grip: number; from: DualLayout } | null>(null);
  useEffect(() => {
    if (!editing) {
      drag.current = null;
      setDraft(null);
    }
  }, [editing]);
  const shown = draft ?? layout;

  const boxOf = (slot: SubtitleSlot): LineBox | null => {
    const area = layer.current?.getBoundingClientRect();
    const line = layer.current?.querySelector(`[data-slot="${slot}"]`)?.getBoundingClientRect();
    if (!area || !line || area.height === 0) return null;
    return { middle: ((line.top + line.height / 2 - area.top) / area.height) * 100, height: (line.height / area.height) * 100 };
  };
  const at = (event: ReactPointerEvent) => {
    const area = layer.current?.getBoundingClientRect();
    return area && area.height > 0 ? ((event.clientY - area.top) / area.height) * 100 : 50;
  };
  const start = (slot: SubtitleSlot, event: ReactPointerEvent<HTMLDivElement>) => {
    const own = boxOf(slot);
    if (!editing || !event.isPrimary || !own) return;
    event.preventDefault();
    // The layer holds the finger: a line that changes edges is made anew and would lose it.
    layer.current?.setPointerCapture(event.pointerId);
    drag.current = { slot, pointer: event.pointerId, grip: at(event) - own.middle, from: layout };
    setDraft(layout);
  };
  const move = (event: ReactPointerEvent) => {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    const own = boxOf(current.slot);
    if (own) setDraft(dragged(current.from, current.slot, at(event) - current.grip, own, boxOf(current.slot === "main" ? "second" : "main")));
  };
  const finish = (keep: boolean) => {
    if (!drag.current) return;
    drag.current = null;
    if (keep && draft) onLayout(draft);
    setDraft(null);
  };

  const texts = {
    main: main || (editing && mainDrawn ? t("player.dual.sample.main") : ""),
    second: second || (editing ? t("player.dual.sample.second") : ""),
  };
  const line = (slot: SubtitleSlot) => {
    const look = looks[slot];
    if (!texts[slot]) return null;
    const style = { "--subs-scale": look.scale, fontFamily: look.font, color: look.color } as CSSProperties;
    return (
      <div
        key={slot}
        data-slot={slot}
        className={`subs__line is-${look.background} ${draft && drag.current?.slot === slot ? "is-dragged" : ""}`}
        style={style}
        onPointerDown={(event) => start(slot, event)}
      >
        {editing && (
          <small className="subs__name">
            <GripHorizontal size={14} />
            {t(slot === "main" ? "player.dual.main" : "player.dual.second")}
          </small>
        )}
        <span>{texts[slot]}</span>
      </div>
    );
  };
  const stack = (edge: SubtitleEdge) => {
    const here = (["main", "second"] as const).filter((slot) => (slot === "main" ? shown.mainEdge : shown.secondEdge) === edge);
    if (here.length === 0) return null;
    // From the edge inwards.
    if (here.length === 2 && !shown.secondOuter) here.reverse();
    return (
      <div className={`subs__stack is-${edge}`} style={{ "--subs-offset": `${shown[edge]}%`, "--subs-gap": `${shown.gap}cqh` } as CSSProperties}>
        {here.map(line)}
      </div>
    );
  };

  return (
    <div
      className={`subs ${editing ? "is-editing" : ""}`}
      ref={layer}
      onPointerMove={move}
      onPointerUp={() => finish(true)}
      onPointerCancel={() => finish(false)}
      onLostPointerCapture={() => finish(false)}
    >
      {stack("top")}
      {stack("bottom")}
    </div>
  );
}
