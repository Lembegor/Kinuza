import { useMemo, useRef, type PointerEvent as ReactPointerEvent } from "react";
import type { LevelKind } from "./LevelGauge";

const moveStartsPx = 14;
const doubleTapMs = 300;
const doubleTapPx = 90;
const holdMs = 380;
const sideShare = 0.35;
// Swipes that start here belong to the system: they pull out its bars.
const systemEdgePx = 28;
const pinchStarts = 0.12;
const scrubLeastSeconds = 90;
const scrubShare = 0.12;
// A tap also reaches the page as mouse events a moment later.
const mouseEchoMs = 700;

export interface TouchActions {
  toggleControls: () => void;
  togglePlay: () => void;
  seekBy: (direction: 1 | -1) => void;
  holdSpeed: (on: boolean) => boolean;
  scrubFrom: () => { time: number; duration: number } | null;
  scrub: (time: number, from: number) => void;
  scrubEnd: (time: number | null) => void;
  levelFrom: (kind: LevelKind) => void;
  level: (change: number) => void;
  levelEnd: () => void;
  fill: (on: boolean) => void;
}

interface Touch {
  id: number;
  x: number;
  y: number;
  lastY: number;
  mode: "wait" | "hold" | "scrub" | "level" | "pinch" | "ignore";
  time: number;
  target: number;
  duration: number;
}

/** Gestures over the picture, for fingers only: a mouse or a pen keeps the desktop behaviour. */
export function useTouchControls(actions: TouchActions) {
  const latest = useRef(actions);
  latest.current = actions;
  const touch = useRef<Touch | null>(null);
  const points = useRef(new Map<number, { x: number; y: number }>());
  const spread = useRef(0);
  const lastTap = useRef({ at: 0, x: 0 });
  const touchedAt = useRef(-mouseEchoMs);
  const hold = useRef<ReturnType<typeof setTimeout>>(undefined);

  return useMemo(() => {
    const distance = () => {
      const [a, b] = [...points.current.values()];
      return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
    };
    const finish = (keep: boolean) => {
      clearTimeout(hold.current);
      const current = touch.current;
      if (current?.mode === "hold") latest.current.holdSpeed(false);
      if (current?.mode === "scrub") latest.current.scrubEnd(keep ? current.target : null);
      if (current?.mode === "level") latest.current.levelEnd();
      touch.current = null;
    };

    return {
      /** True for the mouse events a tap leaves behind. */
      echoes: () => performance.now() - touchedAt.current < mouseEchoMs,
      handlers: {
        onPointerDown(event: ReactPointerEvent<HTMLElement>) {
          if (event.pointerType !== "touch") return;
          touchedAt.current = performance.now();
          points.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
          event.currentTarget.setPointerCapture(event.pointerId);
          if (points.current.size === 2) {
            finish(false);
            spread.current = distance();
            touch.current = { id: event.pointerId, x: 0, y: 0, lastY: 0, mode: "pinch", time: 0, target: 0, duration: 0 };
            return;
          }
          if (points.current.size > 2) return;
          const area = event.currentTarget.getBoundingClientRect();
          const fromEdge = event.clientY < area.top + systemEdgePx || event.clientY > area.bottom - systemEdgePx;
          touch.current = {
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            lastY: event.clientY,
            mode: fromEdge ? "ignore" : "wait",
            time: 0,
            target: 0,
            duration: 0,
          };
          clearTimeout(hold.current);
          hold.current = setTimeout(() => {
            if (touch.current?.mode === "wait") touch.current.mode = latest.current.holdSpeed(true) ? "hold" : "ignore";
          }, holdMs);
        },
        onPointerMove(event: ReactPointerEvent<HTMLElement>) {
          if (event.pointerType !== "touch" || !points.current.has(event.pointerId)) return;
          touchedAt.current = performance.now();
          points.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
          const current = touch.current;
          if (!current) return;
          if (current.mode === "pinch") {
            const change = spread.current > 0 ? distance() / spread.current - 1 : 0;
            if (Math.abs(change) < pinchStarts) return;
            latest.current.fill(change > 0);
            current.mode = "ignore";
            return;
          }
          if (current.id !== event.pointerId) return;
          const area = event.currentTarget.getBoundingClientRect();
          const dx = event.clientX - current.x;
          const dy = event.clientY - current.y;
          if (current.mode === "wait") {
            if (Math.hypot(dx, dy) < moveStartsPx) return;
            clearTimeout(hold.current);
            if (Math.abs(dx) > Math.abs(dy)) {
              const film = latest.current.scrubFrom();
              current.mode = film ? "scrub" : "ignore";
              current.time = film?.time ?? 0;
              current.target = current.time;
              current.duration = film?.duration ?? 0;
            } else {
              current.mode = "level";
              latest.current.levelFrom(current.x - area.left < area.width / 2 ? "brightness" : "volume");
            }
            current.lastY = event.clientY;
            current.x = event.clientX;
            return;
          }
          if (current.mode === "scrub") {
            const span = Math.min(current.duration, Math.max(scrubLeastSeconds, current.duration * scrubShare));
            current.target = Math.min(current.duration, Math.max(0, current.time + (dx / area.width) * span));
            latest.current.scrub(current.target, current.time);
          } else if (current.mode === "level") {
            const change = (current.lastY - event.clientY) / (area.height * 0.8);
            current.lastY = event.clientY;
            latest.current.level(change);
          }
        },
        onPointerUp(event: ReactPointerEvent<HTMLElement>) {
          if (event.pointerType !== "touch") return;
          touchedAt.current = performance.now();
          points.current.delete(event.pointerId);
          const current = touch.current;
          if (!current) return;
          if (points.current.size > 0) {
            if (current.mode !== "pinch") current.mode = "ignore";
            return;
          }
          const tapped = current.mode === "wait";
          finish(true);
          if (!tapped) return;
          const area = event.currentTarget.getBoundingClientRect();
          const now = performance.now();
          const again = now - lastTap.current.at < doubleTapMs && Math.abs(event.clientX - lastTap.current.x) < doubleTapPx;
          lastTap.current = { at: now, x: event.clientX };
          const place = (event.clientX - area.left) / area.width;
          if (!again) latest.current.toggleControls();
          else if (place < sideShare) latest.current.seekBy(-1);
          else if (place > 1 - sideShare) latest.current.seekBy(1);
          else latest.current.togglePlay();
        },
        onPointerCancel(event: ReactPointerEvent<HTMLElement>) {
          points.current.delete(event.pointerId);
          finish(false);
        },
      },
    };
  }, []);
}
