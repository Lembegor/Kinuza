import { t, type MessageKey } from "./i18n";
import { isDesktop, isMac } from "./platform";

export { isAndroid, isDesktop, isLinux, isWindows } from "./platform";

export interface TorrentFile {
  index: number;
  path: string;
  length: number;
  included: boolean;
  downloaded: number;
}

export interface TorrentPreview {
  infoHash: string;
  name: string;
  files: TorrentFile[];
  alreadyAdded: boolean;
}

export type TorrentState = "initializing" | "live" | "paused" | "error" | "parked" | "queued";

export interface TorrentView {
  infoHash: string;
  name: string;
  outputFolder: string;
  state: TorrentState;
  error: string | null;
  progressBytes: number;
  totalBytes: number;
  uploadedBytes: number;
  finished: boolean;
  downloadSpeed: number;
  uploadSpeed: number;
  peers: number;
  files: TorrentFile[];
  uploadEnabled: boolean;
  queueOrder?: number;
  focused?: boolean;
}

export interface AppInfo {
  version: string;
  streamBaseUrl: string;
  defaultDownloadDir: string;
  externalPlayer: string | null;
  sessionReset: boolean;
  listenPort: number;
  updatedFrom: string | null;
}

export interface LaunchRequest {
  kind: "magnet" | "file" | "title" | "friend" | "room";
  value: string;
}

export interface AssociationStatus {
  enabled: boolean;
  overriddenByWindows: boolean;
}

export interface ImdbRating {
  rating: number;
  votes: number;
}

export interface TasteSeed {
  key: string;
  weight: number;
  keep?: boolean;
  reason?: "genre" | "person" | "seen" | "other";
  person?: number;
  extra?: {
    genres: number[];
    keywords: number[];
    directors: number[];
    cast: number[];
    recommendations: number[];
    collection: number | null;
    year: number;
    language: string;
  };
}

export interface TasteFilters {
  kind?: "movie" | "tv";
  anime?: boolean;
  minYear?: number;
  maxYear?: number;
  minRuntime?: number;
  maxRuntime?: number;
  genres?: number[];
  withoutGenres?: number[];
  countries?: string[];
  languages?: string[];
}

export interface TasteRequest {
  seeds: TasteSeed[];
  exclude?: string[];
  filters?: TasteFilters;
  minVotes?: number;
  singleCluster?: boolean;
  limit?: number;
  avoidPeople?: number[];
}

export interface TasteShared {
  group: "genre" | "keyword" | "tag" | "director" | "writer" | "cast" | "composer" | "camera" | "company" | "network" | "collection";
  id: number;
  weight: number;
}

export interface TasteCandidate {
  key: string;
  cluster: number;
  ppr: number;
  cosine: number;
  nearest: { key: string; similarity: number }[];
  negative: number;
  quality: number;
  imdb: number | null;
  votes: number;
  rating: number;
  popularity: number;
  year: number;
  runtime: number;
  episodes: number;
  anime: boolean;
  language: string;
  countries: string[];
  genres: number[];
  people: number[];
  collection: number | null;
  shared: TasteShared[];
  vector: [number, number][];
  avoided: number;
}

export interface TasteResponse {
  ready: boolean;
  titles: number;
  clusters: { seeds: string[]; weight: number; features: TasteShared[] }[];
  candidates: TasteCandidate[];
  seedsFound: number;
  missing: string[];
  profile: { movie: number; tv: number; anime: number; languages: [string, number][]; genres: [number, number][] };
  people: { id: number; role: "director" | "writer" | "cast"; weight: number; titles: number }[];
}

export interface FileDialog {
  title: string;
  filterName: string;
  extensions: string[];
}

const sharedStoreNames = new Set(["catalog-cache", "imdb-ids", "availability", "journal"]);
let personalWritesFrozen = false;

export function freezePersonalWrites(): void {
  personalWritesFrozen = true;
}

export function thawPersonalWrites(): void {
  personalWritesFrozen = false;
}

export function personalWritesAllowed(): boolean {
  return !personalWritesFrozen;
}

function personalWrite<T>(personal: boolean, run: () => Promise<T>): Promise<T> {
  if (personal && personalWritesFrozen) return Promise.reject(new Error("profile_switching"));
  return run();
}

export interface ProfileEntry {
  id: string;
  name: string;
  color: string;
  avatar: string | null;
  main: boolean;
}

export interface ProfilesView {
  active: string;
  ask: boolean;
  profiles: ProfileEntry[];
}

export interface StoredDocument {
  text: string;
  recovered: boolean;
}

const launchEvent = "launch-request";

type Args = Record<string, unknown>;

async function call<T>(command: string, args?: Args): Promise<T> {
  if (isDesktop) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<T>(command, args);
  }
  const { mockInvoke } = await import("./backend.mock");
  return mockInvoke(command, args) as Promise<T>;
}

let appInfoPromise: Promise<AppInfo> | null = null;

export function getAppInfo(): Promise<AppInfo> {
  appInfoPromise ??= call<AppInfo>("app_info");
  return appInfoPromise;
}

export async function streamUrl(infoHash: string, fileIndex: number): Promise<string> {
  if (!isDesktop) return (await import("./backend.mock")).mockStreamUrl;
  const info = await getAppInfo();
  return `${info.streamBaseUrl}/stream/${infoHash}/${fileIndex}`;
}

export async function thumbnailUrl(infoHash: string, fileIndex: number, at: number, width: number): Promise<string> {
  const info = await getAppInfo();
  return `${info.streamBaseUrl}/thumbnail/${infoHash}/${fileIndex}?at=${Math.max(0, Math.round(at))}&width=${Math.round(width)}`;
}

export async function convertedStreamUrl(infoHash: string, fileIndex: number, audio: number, start: number): Promise<string> {
  const info = await getAppInfo();
  const query = `audio=${audio}&start=${start.toFixed(3)}`;
  // WebKit plays converted video only as HLS: it rejects a piped stream without byte ranges.
  if (isMac) return `${info.streamBaseUrl}/hls/${infoHash}/${fileIndex}/index.m3u8?${query}`;
  return `${info.streamBaseUrl}/video/${infoHash}/${fileIndex}?${query}`;
}

export async function voiceStreamUrl(infoHash: string, fileIndex: number, track: number, from: number, stretch: number): Promise<string> {
  const info = await getAppInfo();
  return `${info.streamBaseUrl}/voice/${infoHash}/${fileIndex}?track=${track}&from=${Math.max(0, from).toFixed(3)}&stretch=${stretch.toFixed(7)}`;
}

export async function audioStreamUrl(infoHash: string, fileIndex: number, track: number, start: number): Promise<string> {
  const info = await getAppInfo();
  return `${info.streamBaseUrl}/audio/${infoHash}/${fileIndex}?track=${track}&start=${start.toFixed(3)}`;
}

export interface FfmpegStatus {
  installed: boolean;
  installing: boolean;
  downloadedBytes: number;
  totalBytes: number;
}

export async function subtitleWindowUrl(
  infoHash: string,
  fileIndex: number,
  track: number,
  start: number,
  duration: number,
  filmSeconds: number,
): Promise<string> {
  const info = await getAppInfo();
  const query = `track=${track}&start=${start}&duration=${duration}&length=${Math.round(filmSeconds)}`;
  return `${info.streamBaseUrl}/subtitles/${infoHash}/${fileIndex}?${query}`;
}

export interface SubtitleTrackInfo {
  index: number;
  language: string;
  codec: string;
  title: string;
  isDefault: boolean;
  isForced: boolean;
  isText: boolean;
}

export interface OnlineSubtitle {
  fileId: number;
  language: string;
  release: string;
  downloads: number;
  hearingImpaired: boolean;
  machineTranslated: boolean;
  hashMatch: boolean;
  /** Frames a second the uploader named, 0 when unknown. */
  fps: number;
  trusted: boolean;
  parts: number;
}

export interface SubtitleSyncRequest {
  target: PrintTarget;
  track: number;
  filmSeconds: number;
  cues: { start: number; end: number; letters: number }[];
  available: { start: number; end: number }[];
  expected: number;
}

export interface SubtitleFit {
  scale: number;
  shift: number;
  lead: number;
  wide: boolean;
}

export interface ReportRequest {
  description: string;
  sender: string;
  journal: string;
  settings: string;
  includeLog: boolean;
}

export interface OnlineSubtitleQuery {
  tmdbId: number;
  season: number | null;
  episode: number | null;
  languages: string[];
  moviehash?: string | null;
}

export interface Chapter {
  start: number;
  end: number;
  title: string;
}

export interface MediaTracks {
  audio: AudioTrackInfo[];
  subtitles: SubtitleTrackInfo[];
  chapters: Chapter[];
  duration: number;
  videoCodec: string;
}

export interface DownloadPolicy {
  downloadLimit: number;
  uploadLimit: number;
  maxActiveDownloads: number;
  seedRatio: number;
  cacheLimitGb: number;
  uploadOffByDefault: boolean;
}

export interface StorageInfo {
  freeBytes: number;
  totalBytes: number;
  cacheBytes: number;
}

export interface StorageDisk {
  path: string;
  freeBytes: number;
  totalBytes: number;
}

export interface CacheEntry {
  infoHash: string;
  name: string;
  bytes: number;
  lastPlayed: number;
  inUse: boolean;
}

export type StoragePartId = "library" | "catalog" | "ffmpeg" | "imdb" | "fingerprints" | "logs" | "mpv" | "webCache" | "webData";

export interface StoragePart {
  id: StoragePartId;
  bytes: number;
  clearable: boolean;
  later: boolean;
}

export interface TitleLinks {
  mal: number | null;
  anilist: number | null;
  ru: string | null;
  uk: string | null;
}

export interface ShikimoriAnime {
  id: number;
  russian: string;
  description: string;
  names: string[];
  genres: { name: string; russian: string }[];
}

export interface ShikimoriFound {
  id: number;
  russian: string;
  name: string;
  kind: string;
  year: number | null;
}

export interface MalLink {
  mal: number;
  kind: "movie" | "tv";
  tmdbId: number;
}

export interface ShikimoriName {
  id: number;
  russian: string;
}

export interface StorageReport {
  downloadsDisk: StorageDisk | null;
  dataDisk: StorageDisk | null;
  cache: CacheEntry[];
  parts: StoragePart[];
  webCachePending: boolean;
}

export interface AudioTrackInfo {
  index: number;
  language: string;
  codec: string;
  channels: string;
  title: string;
  isDefault: boolean;
  isOriginal: boolean;
  externalFile?: string;
}

export interface PrintTarget {
  infoHash: string;
  fileIndex: number;
  stretch?: number;
}

export interface SoundSegments {
  intro: { start: number; end: number } | null;
  credits: { start: number; end: number; sceneAfter: boolean } | null;
}

export interface CastDevice {
  id: string;
  name: string;
  maker: string;
  model: string;
  address: string;
}

export interface CastSubtitleChoice {
  kind: "none" | "internal" | "external";
  index?: number;
  text?: boolean;
  content?: string;
}

export interface CastRequest {
  device: string;
  infoHash: string;
  fileIndex: number;
  fileName: string;
  title: string;
  start: number;
  duration: number;
  audio: number | null;
  audioCodec: string;
  audioChannels: string;
  videoCodec: string;
  subtitle: CastSubtitleChoice | null;
  burn: boolean;
  level: number;
}

export interface CastStarted {
  level: number;
  direct: boolean;
  mime: string;
  url: string;
  address: string;
}

export interface CastStatus {
  active: boolean;
  state: string;
  position: number;
  reported: boolean;
  duration: number | null;
  volume: number | null;
}

export const backend = {
  ffmpegStatus: () => call<FfmpegStatus>("ffmpeg_status"),
  ffmpegInstall: () => call<void>("ffmpeg_install"),
  mediaTracks: (infoHash: string, fileIndex: number) => call<MediaTracks>("media_tracks", { infoHash, fileIndex }),
  inspectLink: (link: string, peers: string[] = []) => call<TorrentPreview>("torrent_inspect", { link, peers }),
  inspectFile: (path: string) => call<TorrentPreview>("torrent_inspect", { path }),
  addTorrent: (infoHash: string, files: number[], downloadDir: string | null) =>
    call<void>("torrent_add", { infoHash, files, downloadDir }),
  listTorrents: () => call<TorrentView[]>("torrent_list"),
  pause: (infoHash: string) => call<void>("torrent_pause", { infoHash }),
  setUpload: (infoHash: string, enabled: boolean) => call<void>("torrent_set_upload", { infoHash, enabled }),
  addPeers: (infoHash: string, peers: string[]) => call<number>("torrent_add_peers", { infoHash, peers }),
  castDevices: () => call<CastDevice[]>("cast_devices"),
  castStart: (request: CastRequest) => call<CastStarted>("cast_start", { request }),
  castStatus: () => call<CastStatus>("cast_status"),
  castPlay: () => call<void>("cast_play"),
  castPause: () => call<void>("cast_pause"),
  castVolume: (value: number) => call<void>("cast_volume", { value }),
  castSeekNative: (position: number) => call<boolean>("cast_seek_native", { position }),
  castStop: () => call<void>("cast_stop"),
  resume: (infoHash: string) => call<void>("torrent_resume", { infoHash }),
  excludeFiles: (infoHash: string, files: number[]) => call<void>("torrent_exclude_files", { infoHash, files }),
  focusTorrent: (infoHash: string) => call<void>("torrent_focus", { infoHash }),
  reorderTorrents: (infoHashes: string[]) => call<void>("torrent_reorder", { infoHashes }),
  remove: (infoHash: string, deleteFiles: boolean) =>
    call<void>("torrent_delete", { infoHash, deleteFiles }),
  selectFiles: (infoHash: string, files: number[], downloadDir: string | null) =>
    call<void>("torrent_select_files", { infoHash, files, downloadDir }),
  holdOnline: (infoHash: string) => call<void>("torrent_hold", { infoHash }),
  releaseOnline: (infoHash: string) => call<void>("torrent_release", { infoHash }),
  fileLocation: (infoHash: string, fileIndex: number) =>
    call<string>("file_location", { infoHash, fileIndex }),
  openExternal: (infoHash: string, fileIndex: number) =>
    call<string>("open_external", { infoHash, fileIndex }),
  pickFile: (dialog: FileDialog) => call<string | null>("file_pick", { dialog }),
  pickSaveTarget: (dialog: FileDialog & { defaultName: string }) => call<string | null>("file_save_target", { dialog }),
  readFileBytes: (path: string) => call<ArrayBuffer>("read_file_bytes", { path }),
  findOnlineSubtitles: (apiKey: string, query: OnlineSubtitleQuery) =>
    call<OnlineSubtitle[]>("online_subtitles_search", { apiKey, query }),
  buildReport: (request: ReportRequest) => call<string>("report_build", { request }),
  sendReport: (token: string, chatId: string, request: ReportRequest) => call<void>("report_send", { token, chatId, request }),
  subtitleFileHash: (infoHash: string, fileIndex: number) => call<string>("subtitle_file_hash", { infoHash, fileIndex }),
  audioPrint: (target: PrintTarget, part: "head" | "tail", seconds: number) => call<boolean>("audio_print", { target, part, seconds }),
  audioPrintCancel: () => call<void>("audio_print_cancel"),
  audioOffset: (reference: PrintTarget, other: PrintTarget) =>
    call<{ seconds: number; matchedSeconds: number } | null>("audio_offset", { reference, other }),
  subtitleSync: (request: SubtitleSyncRequest) => call<SubtitleFit>("subtitle_sync", { request }),
  audioSegments: (target: PrintTarget, duration: number, neighbours: PrintTarget[]) =>
    call<SoundSegments>("audio_segments", { target, duration, neighbours }),
  torrentFileMap: (infoHash: string, fileIndex: number, buckets: number) =>
    call<number[]>("torrent_file_map", { infoHash, fileIndex, buckets }),
  async saveScreenshot(png: Uint8Array, label: string): Promise<string> {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<string>("save_screenshot", png, { headers: { "x-kinuza-label": encodeURIComponent(label) } });
  },
  mediaSessionStart: (now: { title: string; subtitle: string; coverUrl: string | null; duration: number }) =>
    call<void>("media_session_start", { now }),
  mediaSessionState: (playing: boolean, position: number) => call<void>("media_session_state", { playing, position }),
  mediaSessionStop: () => call<void>("media_session_stop"),
  downloadOnlineSubtitle: (apiKey: string, fileId: number) =>
    call<ArrayBuffer>("online_subtitles_download", { apiKey, fileId }),
  deviceAdjust: (kind: "brightness" | "volume", change: number) => call<number | null>("device_adjust", { kind, change }),
  /** The sides of the window that lie under Android's bars, in CSS pixels. */
  deviceInsets: () => call<{ top: number; right: number; bottom: number; left: number } | null>("device_insets"),
  deviceSystemPicture: (films: "off" | "large" | "all") => call<void>("device_system_picture", { films }),
  deviceWifiOnly: (on: boolean) => call<void>("device_wifi_only", { on }),
  deviceStorages: () => call<{ path: string; removable: boolean }[]>("device_storages"),
  deviceLeave: () => call<void>("device_leave"),
  deviceMini: (on: boolean, width: number, height: number) => call<void>("device_mini", { on, width, height }),
  deviceFullscreen: (on: boolean) => call<void>("device_fullscreen", { on }),
  configureTray: (enabled: boolean, labels: { open: string; quit: string; tooltip: string }) =>
    call<void>("tray_configure", { enabled, labels }),
  writeTextFile: (path: string, contents: string) => call<void>("write_text_file", { path, contents }),
  setDownloadPolicy: (policy: DownloadPolicy) => call<void>("torrent_set_policy", { policy }),
  storageInfo: (downloadDir: string | null) => call<StorageInfo>("storage_info", { downloadDir }),
  logWrite: (level: "info" | "warn" | "error", message: string) => call<void>("log_write", { level, message }),
  openLogs: () => call<void>("logs_open"),
  clearStreamCache: () => call<number>("stream_cache_clear"),
  storageReport: (downloadDir: string | null) => call<StorageReport>("storage_report", { downloadDir }),
  wikidataLinks: (kind: "movie" | "tv", tmdbId: number) => call<TitleLinks | null>("wikidata_links", { kind, tmdbId }),
  shikimoriAnime: (id: number) => call<ShikimoriAnime | null>("shikimori_anime", { id }),
  shikimoriNames: (ids: number[]) => call<ShikimoriName[] | null>("shikimori_names", { ids }),
  shikimoriSearch: (query: string) => call<ShikimoriFound[] | null>("shikimori_search", { query }),
  wikidataByMal: (ids: number[]) => call<MalLink[] | null>("wikidata_by_mal", { ids }),
  catalogLookup: (keys: { kind: string; id: number }[]) => call<string[] | null>("catalog_lookup", { keys }),
  catalogSearch: (query: string) => call<string[] | null>("catalog_search", { query }),
  clearStoragePart: (id: StoragePartId) => call<number>("storage_clear_part", { id }),
  dropCached: (infoHash: string) => call<number>("storage_drop_cached", { infoHash }),
  freeDownload: (infoHash: string) => call<number>("storage_free_download", { infoHash }),
  takeLaunchRequest: () => call<LaunchRequest | null>("take_launch_request"),
  associationStatus: () => call<AssociationStatus>("associations_status"),
  setAssociations: (enabled: boolean) => call<AssociationStatus>("associations_set", { enabled }),
  openDefaultAppsSettings: () => call<void>("open_default_apps_settings"),
  imdbRating: (imdbId: string) => call<ImdbRating | null>("imdb_rating", { imdbId }),
  imdbRatings: (imdbIds: string[]) => call<Record<string, ImdbRating>>("imdb_ratings", { imdbIds }),
  storeGet: (name: string, main = false) => call<StoredDocument | null>("store_get", { name, main }),
  storeSet: (name: string, value: string, allowShrink = false, main = false) =>
    personalWrite(!main && !sharedStoreNames.has(name), () => call<void>("store_set", { name, value, allowShrink, main })),
  profilesList: () => call<ProfilesView>("profiles_list"),
  profilesCreate: (name: string, color: string) => call<string>("profiles_create", { name, color }),
  profilesSwitch: (id: string) => call<void>("profiles_switch", { id }),
  profilesUpdate: (id: string, change: { name?: string; color?: string }) => call<void>("profiles_update", { id, name: change.name ?? null, color: change.color ?? null }),
  profilesRemove: (id: string) => call<void>("profiles_remove", { id }),
  profilesSetAsk: (ask: boolean) => call<void>("profiles_set_ask", { ask }),
  profilesOtherSources: () => call<string[]>("profiles_other_sources"),
  appLog: (message: string) => (isDesktop ? call<void>("app_log", { message }).catch(() => undefined) : Promise.resolve()),
  warm: (infoHash: string, fileIndex: number, full: boolean) => call<void>("torrent_warm", { infoHash, fileIndex, full }),
  stopEngine: () => call<void>("engine_stop"),
  activityAppend: (events: object[]) => personalWrite(true, () => call<number>("activity_append", { events })),
  activityRead: (since?: number) => call<object[]>("activity_read", { since: since ?? null }),
  activityEdit: (remove: string[], upsert: object[]) => personalWrite(true, () => call<number>("activity_edit", { remove, upsert })),
  activityPrune: (before: number) => personalWrite(true, () => call<number>("activity_prune", { before })),
  tasteRecommend: (request: TasteRequest) => call<TasteResponse>("taste_recommend", { request }),
};

export async function onLaunchRequest(handler: (request: LaunchRequest) => void): Promise<() => void> {
  if (!isDesktop) return () => undefined;
  const { listen } = await import("@tauri-apps/api/event");
  return listen<LaunchRequest>(launchEvent, (event) => handler(event.payload));
}

const errorMessages: Record<string, MessageKey> = {
  associations_failed: "errors.associationsFailed",
  settings_unavailable: "errors.settingsUnavailable",
  metadata_timeout: "errors.metadataTimeout",
  torrent_not_inspected: "errors.torrentNotInspected",
  torrent_not_found: "errors.torrentNotFound",
  last_file: "errors.lastFile",
  torrent_file_unreadable: "errors.torrentFileUnreadable",
  no_external_player: "errors.noExternalPlayer",
  file_too_large: "errors.fileTooLarge",
  file_unreadable: "errors.fileUnreadable",
  file_not_chosen: "errors.fileUnreadable",
  store_unwritable: "library.saveFailed",
  bad_info_hash: "errors.badInfoHash",
  bad_link: "errors.badLink",
  auth_required: "errors.trackerAuth",
  magnet_not_found: "errors.releaseUnavailable",
  torrent_file_unavailable: "errors.releaseUnavailable",
  gateway_login: "errors.serverLogin",
  gateway_challenge: "errors.serverLogin",
  gateway_down: "errors.serverDown",
  gateway_timeout: "errors.serverDown",
  timeout: "errors.trackerTimeout",
  cancelled: "errors.trackerCancelled",
  library_unreadable: "errors.libraryUnreadable",
  disk_full: "errors.diskFull",
  tracker_busy: "errors.trackerBusy",
  report_failed: "report.failed",
  report_unconfigured: "report.unconfigured",
  report_empty: "report.empty",
  storage_in_use: "storage.inUse",
  storage_clear_failed: "storage.failed",
  account_not_ready: "errors.accountNotReady",
  account_down: "errors.accountDown",
  account_timeout: "errors.accountTimeout",
  account_browser_failed: "errors.accountBrowser",
  account_listen_failed: "errors.accountBrowser",
  account_signed_out: "errors.accountSignedOut",
  account_store_failed: "errors.accountStore",
  google_refused: "errors.accountGoogle",
  google_unreachable: "errors.accountDown",
  google_email_unverified: "errors.accountEmail",
  friend_not_found: "errors.friendNotFound",
  friend_self: "errors.friendSelf",
  friend_limit: "errors.friendLimit",
  friend_pending_limit: "errors.friendLimit",
  friend_too_often: "errors.friendTooOften",
  sync_too_large: "errors.syncTooLarge",
  sync_newer: "errors.syncNewer",
  sync_damaged: "errors.syncDamaged",
  avatar_too_large: "errors.avatarTooLarge",
  party_not_found: "errors.partyNotFound",
  party_full: "errors.partyFull",
  party_banned: "errors.partyBanned",
  party_old_app: "errors.partyOldApp",
  party_busy: "errors.partyBusy",
  party_not_allowed: "errors.partyNotAllowed",
  party_no_source: "errors.partyNoSource",
  party_offline: "errors.partyOffline",
  cast_device_gone: "errors.castDeviceGone",
  cast_unreachable: "errors.castUnreachable",
  cast_refused: "errors.castRefused",
  cast_no_network: "errors.castNoNetwork",
  cast_server_failed: "errors.castServer",
  cast_not_active: "errors.castNotActive",
};

export function describeError(error: unknown): string {
  const code = typeof error === "string" ? error : error instanceof Error ? error.message : "";
  if (code.startsWith("mpv_failed:")) return t("errors.mpvFailed", { detail: code.slice("mpv_failed:".length) });
  if (code === "mpv_timeout" || code === "mpv_gone" || code === "mpv_start_failed") return t("errors.mpvUnavailable");
  const known = errorMessages[code];
  if (known) return t(known);
  return code ? t("errors.code", { code }) : t("errors.unknown");
}
