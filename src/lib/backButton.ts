import { backend } from "./backend";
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
 * innermost first, so Back presses it. On the first page it leaves the app in the background: downloads go on.
 */
function goBack(): void {
  if (overlayOpen()) {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
  } else if (hasHistory()) {
    window.history.back();
  } else {
    void backend.deviceLeave().catch(() => undefined);
  }
}

export function listenForBack(): void {
  if (!isAndroid) return;
  void import("@tauri-apps/api/app")
    .then(({ onBackButtonPress }) => onBackButtonPress(goBack))
    .catch((error) => backend.appLog(`ui: the Back button stays with Android: ${String(error)}`));
}
