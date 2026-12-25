import { isAndroid } from "./platform";

const holdable = ".poster-card";

/** A long press does for a finger what hovering does for a mouse: it shows the actions of a card until the next tap elsewhere. */
export function listenForHold(): void {
  if (!isAndroid) return;
  let held: Element | null = null;
  const release = () => {
    held?.classList.remove("is-held");
    held = null;
  };
  window.addEventListener("contextmenu", (event) => {
    const card = (event.target as Element | null)?.closest(holdable) ?? null;
    if (!card || card === held) return;
    release();
    held = card;
    card.classList.add("is-held");
  });
  window.addEventListener(
    "pointerdown",
    (event) => {
      if (held && !held.contains(event.target as Node) && !(event.target as Element).closest(".poster-slot__dismiss, .dismiss-menu")) release();
    },
    true,
  );
}
