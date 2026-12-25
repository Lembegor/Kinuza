import { isAndroid } from "./platform";

const overlays = "[role=dialog], [role=alertdialog], [role=menu], .player.is-full";

function overlayOpen(): boolean {
  return [...document.querySelectorAll(overlays)].some((element) => element.getClientRects().length > 0);
}

function hasHistory(): boolean {
  return ((window.history.state as { idx?: number } | null)?.idx ?? 0) > 0;
}

/**
 * Android's Back closes what is on top, then goes a page back. Everything that opens over a page already closes on Escape,
 * innermost first, so Back presses it. MainActivity.kt puts the app in the background when this returns false.
 */
function goBack(): boolean {
  if (overlayOpen()) {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
    return true;
  }
  if (!hasHistory()) return false;
  window.history.back();
  return true;
}

export function listenForBack(): void {
  if (isAndroid) (window as unknown as { __kinuzaBack: () => boolean }).__kinuzaBack = goBack;
}
