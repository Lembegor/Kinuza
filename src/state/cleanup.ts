import { backend } from "../lib/backend";
import { t } from "../lib/i18n";
import { report } from "../lib/journal";
import { isWatched, useLibrary, type Progress } from "./library";
import { useSettings } from "./settings";
import { useTorrents } from "./torrents";
import { useUi } from "./ui";

const checkDelayMs = 4000;
const markSettleMs = 2 * 60_000;
let recheckTimer: ReturnType<typeof setTimeout> | undefined;

function freshMark(progress: Progress | undefined, now: number): boolean {
  return progress !== undefined && progress.duration <= 1 && now - (progress.updatedAt ?? 0) < markSettleMs;
}

async function deleteWatchedDownloads(): Promise<void> {
  if (!useSettings.getState().autoDeleteWatched) return;
  const shared = await backend.profilesOtherSources().catch(() => null);
  if (shared === null) return;
  const others = new Set(shared);
  const now = Date.now();
  const { sources, progress } = useLibrary.getState();
  const { byHash } = useTorrents.getState();
  const playing = useUi.getState().player?.unitKey;

  const unitsByTorrent = new Map<string, string[]>();
  for (const [unit, list] of Object.entries(sources)) {
    for (const source of list) unitsByTorrent.set(source.infoHash, [...(unitsByTorrent.get(source.infoHash) ?? []), unit]);
  }

  for (const [infoHash, units] of unitsByTorrent) {
    const torrent = byHash[infoHash];
    const downloaded = torrent !== undefined && torrent.finished && torrent.totalBytes > 0;
    if (!downloaded || others.has(infoHash.toLowerCase()) || units.includes(playing ?? "") || !units.every((unit) => isWatched(progress[unit]))) continue;
    if (units.some((unit) => freshMark(progress[unit], now))) {
      clearTimeout(recheckTimer);
      recheckTimer = setTimeout(() => void deleteWatchedDownloads(), markSettleMs + checkDelayMs);
      continue;
    }

    void backend
      .remove(infoHash, true)
      .then(() => {
        useLibrary.getState().removeTorrent(infoHash);
        void useTorrents.getState().refresh();
        useUi.getState().toast(t("settings.autoDelete.done", { title: torrent.name }), "info");
      })
      .catch((error) => report("downloads", "journal.cleanup.failed", error));
  }
}

export function startWatchedCleanup(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void deleteWatchedDownloads(), checkDelayMs);
  };
  const stopLibrary = useLibrary.subscribe(schedule);
  const stopPlayer = useUi.subscribe(schedule);
  return () => {
    clearTimeout(timer);
    stopLibrary();
    stopPlayer();
  };
}
