import type { SubtitleBackground, SubtitleColor } from "../state/settings";

export type SubtitleEdge = "top" | "bottom";
export type SubtitleSlot = "main" | "second";

/** Where two subtitles stand and how the second one looks; the first keeps the look of a single subtitle. */
export interface DualLayout {
  mainEdge: SubtitleEdge;
  secondEdge: SubtitleEdge;
  /** How far the lines at each edge stand from it, in per cent of the picture's height. */
  top: number;
  bottom: number;
  /** With both at one edge: the second one is the further from it. */
  secondOuter: boolean;
  /** Between two lines at one edge, in per cent of the height. */
  gap: number;
  /** The size of the second line against the first. */
  secondScale: number;
  secondColor: SubtitleColor;
  secondBackground: SubtitleBackground;
  /** Subtitles with a design of their own keep it, drawn by the player where their author put them. */
  keepStyle: boolean;
}

export const dualDefaults: DualLayout = {
  mainEdge: "bottom",
  secondEdge: "top",
  top: 0,
  bottom: 0,
  secondOuter: true,
  gap: 1,
  secondScale: 0.85,
  secondColor: "white",
  secondBackground: "outline",
  keepStyle: true,
};

export const furthestOffset = 40;
export const widestGap = 20;
const snapsWithin = 2.5;

export type DualPreset = "split" | "splitSwapped" | "bottom" | "top";

export const dualPresets: Record<DualPreset, Pick<DualLayout, "mainEdge" | "secondEdge" | "secondOuter">> = {
  split: { mainEdge: "bottom", secondEdge: "top", secondOuter: true },
  splitSwapped: { mainEdge: "top", secondEdge: "bottom", secondOuter: true },
  bottom: { mainEdge: "bottom", secondEdge: "bottom", secondOuter: true },
  top: { mainEdge: "top", secondEdge: "top", secondOuter: true },
};

export function presetOf(layout: DualLayout): DualPreset {
  if (layout.mainEdge === layout.secondEdge) return layout.mainEdge;
  return layout.mainEdge === "bottom" ? "split" : "splitSwapped";
}

export function swapped(layout: DualLayout): DualLayout {
  if (layout.mainEdge === layout.secondEdge) return { ...layout, secondOuter: !layout.secondOuter };
  return { ...layout, mainEdge: layout.secondEdge, secondEdge: layout.mainEdge };
}

export interface LineBox {
  /** The middle and the height of a line, in per cent of the picture's height from its top. */
  middle: number;
  height: number;
}

const limited = (value: number, most: number) => Math.round(Math.min(most, Math.max(0, value)) * 10) / 10;
const snapped = (value: number) => (value < snapsWithin ? 0 : value);

/** The layout with `slot` dragged so that its middle is at `middle`. Near the other line it joins it at the same edge. */
export function dragged(layout: DualLayout, slot: SubtitleSlot, middle: number, own: LineBox, other: LineBox | null): DualLayout {
  const edge: SubtitleEdge = middle < 50 ? "top" : "bottom";
  const away = (box: LineBox) => (edge === "top" ? box.middle - box.height / 2 : 100 - box.middle - box.height / 2);
  const here = away({ middle, height: own.height });
  const edges = slot === "main" ? { mainEdge: edge } : { secondEdge: edge };
  const otherEdge = slot === "main" ? layout.secondEdge : layout.mainEdge;
  if (!other || otherEdge !== edge) return { ...layout, ...edges, [edge]: limited(snapped(here), furthestOffset) };

  const outer = Math.abs((edge === "top" ? 0 : 100) - middle) > Math.abs((edge === "top" ? 0 : 100) - other.middle);
  const secondOuter = slot === "second" ? outer : !outer;
  if (!outer) return { ...layout, ...edges, secondOuter, [edge]: limited(snapped(here), furthestOffset) };
  const between = here - (away(other) + other.height);
  // Crossing over the other line changes the order only; the distance it had is kept.
  const gap = secondOuter === layout.secondOuter && layout.mainEdge === layout.secondEdge ? limited(between, widestGap) : layout.gap;
  return { ...layout, ...edges, secondOuter, gap };
}

/** Settings written by hand or by a newer version must not break the player. */
export function dualLayoutOf(stored: Partial<DualLayout> | undefined): DualLayout {
  return { ...dualDefaults, ...stored };
}
