import { create } from "zustand";

/** A moment in milliseconds, or the end of what is playing. */
export type SleepAt = number | "end" | null;

/** Lives outside the player: the timer goes on through the episodes, each of which opens the player anew. */
export const useSleepTimer = create<{ at: SleepAt; set: (at: SleepAt) => void }>((set) => ({
  at: null,
  set: (at) => set({ at }),
}));

export const sleepMinutes = [15, 30, 45, 60, 90];
