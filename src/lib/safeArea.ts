import { backend } from "./backend";
import { isAndroid } from "./platform";

/**
 * Where Android's bars and the camera are. New web views tell the page themselves through `env(safe-area-inset-*)`; older
 * ones answer zero, and the clock would lie on the title bar. touch.css takes the larger of the two.
 */
export function followSystemBars(): void {
  if (!isAndroid) return;
  const read = () =>
    void backend
      .deviceInsets()
      .then((insets) => {
        if (!insets) return;
        for (const [side, pixels] of Object.entries(insets)) document.documentElement.style.setProperty(`--inset-${side}`, `${pixels}px`);
      })
      .catch(() => undefined);
  // MainActivity.kt says when they change: a film hides the bars, a split screen moves them.
  window.addEventListener("kinuza-insets", read);
  read();
}
