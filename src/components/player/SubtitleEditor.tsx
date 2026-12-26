import type { ReactNode } from "react";
import { ArrowUpDown, X } from "lucide-react";
import { dualDefaults, dualPresets, presetOf, swapped, widestGap, type DualLayout, type DualPreset, type SubtitleSlot } from "../../lib/dualSubtitles";
import { useT } from "../../lib/i18n";
import type { SubtitleBackground, SubtitleColor } from "../../state/settings";

const secondScales = [0.7, 0.85, 1, 1.2];
const mainScales = [0.8, 1, 1.3];
const backgrounds: SubtitleBackground[] = ["outline", "shadow", "box"];

export interface MainLook {
  scale: number;
  color: SubtitleColor;
  background: SubtitleBackground;
}

/** Sets up two subtitles while both stay in sight: the lines themselves are dragged over the film (SubtitleLayer). */
export function SubtitleEditor({
  layout,
  shown,
  look,
  colors,
  styled,
  delays,
  onLayout,
  onLook,
  onDelay,
  onClose,
}: {
  layout: DualLayout;
  /** Where the lines really are: a designed subtitle does not move, and the second one makes way for it. */
  shown: DualLayout;
  look: MainLook;
  colors: Record<SubtitleColor, string>;
  /** The main subtitle has a design of its own. */
  styled: boolean;
  delays: Record<SubtitleSlot, ReactNode>;
  onLayout: (layout: DualLayout) => void;
  onLook: (change: Partial<MainLook>) => void;
  onDelay: (slot: SubtitleSlot, step: number) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const change = (part: Partial<DualLayout>) => onLayout({ ...layout, ...part });
  const current = presetOf(layout);
  const together = layout.mainEdge === layout.secondEdge;
  const clearOf = shown.mainEdge === shown.secondEdge ? shown.mainEdge : null;

  const lookRows = (slot: SubtitleSlot) => {
    const second = slot === "second";
    const scale = second ? layout.secondScale : look.scale;
    const color = second ? layout.secondColor : look.color;
    const background = second ? layout.secondBackground : look.background;
    return (
      <section className="subs-editor__line">
        <h3>{t(second ? "player.dual.second" : "player.dual.main")}</h3>
        <div className="subs-editor__row" role="group" aria-label={t("player.subtitles.size")}>
          {(second ? secondScales : mainScales).map((value) => (
            <button
              key={value}
              className={`chip ${Math.abs(scale - value) < 0.01 ? "is-active" : ""}`}
              aria-label={`${t("player.subtitles.size")} ${Math.round(value * 100)}%`}
              onClick={() => (second ? change({ secondScale: value }) : onLook({ scale: value }))}
            >
              <span style={{ fontSize: `${Math.round(9 + value * 6)}px` }}>A</span>
            </button>
          ))}
          {(Object.keys(colors) as SubtitleColor[]).map((name) => (
            <button
              key={name}
              className={`chip chip--swatch ${color === name ? "is-active" : ""}`}
              aria-label={t(`player.subtitles.color.${name}`)}
              title={t(`player.subtitles.color.${name}`)}
              style={{ "--swatch": colors[name] } as React.CSSProperties}
              onClick={() => (second ? change({ secondColor: name }) : onLook({ color: name }))}
            />
          ))}
        </div>
        <div className="subs-editor__row">
          {backgrounds.map((name) => (
            <button key={name} className={`chip ${background === name ? "is-active" : ""}`} onClick={() => (second ? change({ secondBackground: name }) : onLook({ background: name }))}>
              {t(`player.subtitles.background.${name}`)}
            </button>
          ))}
        </div>
        <div className="subs-editor__row subs-editor__delay">
          <span>{t("player.delay.subtitles")}</span>
          <button className="chip" aria-label={t("player.delay.earlier")} title={t("player.delay.earlier")} onClick={() => onDelay(slot, -0.1)}>
            −
          </button>
          <b>{delays[slot]}</b>
          <button className="chip" aria-label={t("player.delay.later")} title={t("player.delay.later")} onClick={() => onDelay(slot, 0.1)}>
            +
          </button>
        </div>
      </section>
    );
  };

  return (
    <div className={`player__panel subs-editor ${clearOf ? `is-away-from-${clearOf}` : ""}`} role="dialog" aria-label={t("player.dual.title")}>
      <div className="player__panel-head">
        <div>
          <strong>{t("player.dual.title")}</strong>
          <p>{t("player.dual.hint")}</p>
        </div>
        <button className="icon-button" aria-label={t("common.close")} onClick={onClose}>
          <X size={18} />
        </button>
      </div>
      <div className="subs-editor__body">
        <div className="subs-editor__presets">
          {(Object.keys(dualPresets) as DualPreset[]).map((preset) => (
            <button key={preset} className={`subs-editor__preset is-${preset} ${preset === current ? "is-active" : ""}`} aria-pressed={preset === current} onClick={() => change({ ...dualPresets[preset], top: 0, bottom: 0 })}>
              <i aria-hidden="true">
                <b />
                <b />
              </i>
              <span>{t(`player.dual.preset.${preset}`)}</span>
            </button>
          ))}
        </div>
        <div className="subs-editor__row">
          <button className="chip" onClick={() => onLayout(swapped(layout))}>
            <ArrowUpDown size={15} />
            {t("player.dual.swap")}
          </button>
          {together && (
            <label className="subs-editor__gap">
              <span>{t("player.dual.gap")}</span>
              <input type="range" min={0} max={widestGap} step={0.5} value={layout.gap} onChange={(event) => change({ gap: Number(event.target.value) })} />
            </label>
          )}
          {styled && (
            <button className={`chip ${layout.keepStyle ? "is-active" : ""}`} aria-pressed={layout.keepStyle} title={t("player.dual.keepStyle.note")} onClick={() => change({ keepStyle: !layout.keepStyle })}>
              {t("player.dual.keepStyle")}
            </button>
          )}
          <button className="chip" onClick={() => onLayout(dualDefaults)}>
            {t("player.delay.reset")}
          </button>
        </div>
        <div className="subs-editor__lines">
          {lookRows("main")}
          {lookRows("second")}
        </div>
      </div>
    </div>
  );
}
