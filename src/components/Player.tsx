import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type Ref } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  ArrowUp,
  AudioLines,
  Camera,
  Captions,
  CaptionsOff,
  Ear,
  Check,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Frame,
  Gauge,
  Globe,
  ListVideo,
  LoaderCircle,
  Maximize,
  PictureInPicture2,
  Minimize,
  Moon,
  Pause,
  Play,
  RotateCcw,
  Rows2,
  RotateCw,
  Settings2,
  SkipBack,
  SkipForward,
  TriangleAlert,
  Users,
  Volume1,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  backend,
  convertedStreamUrl,
  describeError,
  voiceStreamUrl,
  getAppInfo,
  isDesktop,
  streamUrl,
  thumbnailUrl,
  type AudioTrackInfo,
  type Chapter,
  type OnlineSubtitle,
  type PrintTarget,
  type SoundSegments,
  type SubtitleTrackInfo,
  type TorrentFile,
} from "../lib/backend";
import { t, tn, useT, type MessageKey } from "../lib/i18n";
import { languageCode, languageName, threeLetterCodes } from "../lib/languages";
import { beforeAppClose } from "../lib/lifecycle";
import { setMiniWindow } from "../lib/miniWindow";
import { formatBytes, formatClock, formatSpeed } from "../lib/format";
import { baseName, isSubtitleFile, parseEpisode, qualityFromSize, qualityRank } from "../lib/parse";
import {
  compareSubtitleLabels,
  decodeSubtitleBytes,
  describeSubtitleFile,
  parseSubtitles,
  type Cue,
  type SubtitleLabel,
} from "../lib/subtitles";
import { dualLayoutOf, swapped, type SubtitleSlot } from "../lib/dualSubtitles";
import { asWritten, filmTimeOf, isAsWritten, likelyTiming, retimeSubtitles, sameRate, scaleBetween, spokenLines, type SubtitleTiming } from "../lib/subtitleTiming";
import { imageUrl, tmdb, type Episode } from "../lib/tmdb";
import { useAsync } from "../lib/useAsync";
import { pickInitialSource, sortSources } from "../lib/sources";
import { useSoundSegments } from "./useSoundSegments";
import { PlayerEpisodes } from "./PlayerEpisodes";
import { episodeLayout, inLayout } from "../lib/episodeLayout";
import { isWatched, titleKey, unitKey, useLibrary, type Source } from "../state/library";
import { systemFilms, useSettings, type AnimeUpscale, type AudioMode, type SubtitleBackground, type SubtitleColor, type SubtitleFont, type VideoQuality } from "../state/settings";
import { sleepMinutes, useSleepTimer } from "../state/sleepTimer";
import { calmTorrentPolling, fileProgress, useTorrents } from "../state/torrents";
import { useUi, type PlayerSession } from "../state/ui";
import { report } from "../lib/journal";
import { audioFiltersBroken, mpv, noteAudioFiltersBroken } from "../lib/mpv";
import { HotkeyList } from "./HotkeyList";
import { WindowButtons } from "./Shell";
import { useConvertedAudio } from "./useConvertedAudio";
import { useEmbeddedSubtitles, useMediaTracks, type MediaTracksState } from "./useMediaTracks";
import { useMpvMode, useMpvVideo, type MediaHandlers } from "./useMpvVideo";
import { useAudioEffects } from "./player/audioEffects";
import { useMediaSession } from "./player/mediaSession";
import { StatsPanel } from "./player/StatsPanel";
import { isAndroid, isLinux, isMac } from "../lib/platform";
import { recordActivity, titleOf } from "../state/activity";
import { warmFile } from "../state/warmup";
import { placementFor, usePlayerPlacement, type Placement } from "../state/playerPlacement";
import { usePlayerHost } from "./player/usePlayerHost";
import { LevelGauge, type LevelGaugeHandle } from "./player/LevelGauge";
import { SubtitleAligner } from "./player/SubtitleAligner";
import { SubtitleEditor } from "./player/SubtitleEditor";
import { SubtitleLayer, type LineLook } from "./player/SubtitleLayer";
import { useCueText } from "./player/useCueText";
import { useHot, useOnBattery } from "./player/usePower";
import { useSleep } from "./player/useSleep";
import { useSubtitleSync } from "./player/useSubtitleSync";
import { useTouchControls } from "./player/useTouchControls";
import { LanguageFlag } from "./LanguageFlag";
import { cutName, pictureBadge, pictureMarks, releaseCut, sourceName, voiceGroups } from "../lib/releaseNames";
import type { ReleaseVoice } from "../lib/trackNames";
import type { PickHealth } from "../state/autoPick";
import {
  audioFace,
  audioFileFace,
  audioFileGuess,
  sameVoice,
  soundInfo,
  subtitleFace,
  subtitleFileFace,
  voiceFace,
  voicedBy,
  type SoundInfo,
  type TrackGuess,
  type VoiceLike,
} from "../lib/trackNames";
import type { KeptSubtitle } from "../lib/account";
import { audioWish, subtitleWish, wantedAudioLanguage } from "../lib/voicePreference";
import { autoPlay, choosePick, commitPick, healthOf, inspectPick, requestPick, useAutoPick, type PickCandidate, type PickTarget } from "../state/autoPick";
import { sourceNames } from "../lib/trackers";
import { usePartyPlayback, type PartyControls } from "./party/usePartyPlayback";
import { PartyControlButton, PartyPlayerOverlay } from "./party/PartyPlayerOverlay";
import { CastButton } from "./cast/CastButton";
import type { CastJob } from "../state/cast";
import { requestSubtitles, sendReaction, useParty } from "../state/party";
import { partyReactions } from "../lib/party";
import type { PartyTrack } from "../lib/party";

const controlsHideDelayMs = 3000;
const progressSaveIntervalMs = 5000;
const seekStepSeconds = 10;
const longSeekStepSeconds = 60;
const volumeStep = 0.05;
const volumeMax = 1.5;
const zoomStep = 0.1;
const zoomMin = 1;
const zoomMax = 3;
const aspectChoices = ["auto", "16:9", "4:3", "21:9", "2.35:1", "1:1"] as const;
type AspectChoice = (typeof aspectChoices)[number];
const thumbnailWidth = 240;
// A tablet decodes the film and draws the thumbnail on the same few cores, so it waits until the finger rests.
const thumbnailHoverDelayMs = isAndroid ? 250 : 90;
const thumbnailBuckets = 160;
// A preview takes a tablet most of a second, so a swipe may only ask for a new one now and then.
const scrubPreviewStepSeconds = 5;
const thumbnailMinStepSeconds = 4;
const pieceBuckets = 240;
const pieceRefreshMs = 2000;
const chapterRestartSeconds = 3;
const hashWaitMs = 6000;
const stallLongSeconds = 20;
const stallWindowMs = 3 * 60 * 1000;
const stallsToSuggest = 3;
const healthCheckMs = 5000;
const droppedFramesPerCheck = 25;
const badChecksToSimplify = 2;
const qualitySteps: VideoQuality[] = ["high", "balanced", "fast"];
const upscaleMaxHeight = 1100;
const upscaleLevels: AnimeUpscale[] = ["off", "normal", "max"];
const qualityProperties: Record<VideoQuality, [string, unknown][]> = {
  high: [["scale", "ewa_lanczossharp"], ["dscale", "mitchell"], ["cscale", "spline36"], ["deband", true]],
  // Two thirds of the work of "high" is its scaler, and next to spline36 it is hard to tell. A tablet does without debanding.
  balanced: [["scale", "spline36"], ["dscale", "mitchell"], ["cscale", "spline36"], ["deband", !isAndroid]],
  // OpenGL ES cannot smooth 16-bit textures, so mpv drops plain bilinear on 10-bit video there and shows raw pixels.
  fast: isAndroid
    ? [["scale", "catmull_rom"], ["dscale", "catmull_rom"], ["cscale", "catmull_rom"], ["deband", false]]
    : [["scale", "bilinear"], ["dscale", "bilinear"], ["cscale", "bilinear"], ["deband", false]],
};
const subtitleFonts: Record<SubtitleFont, { mpv: string; css: string }> = {
  sans: { mpv: isMac ? "Helvetica Neue Medium" : isAndroid ? "Roboto Medium" : "Segoe UI Semibold", css: "system-ui, 'Segoe UI', 'Noto Sans', sans-serif" },
  serif: { mpv: isAndroid ? "Noto Serif" : "Georgia", css: "Georgia, 'Noto Serif', 'DejaVu Serif', serif" },
  rounded: { mpv: "Trebuchet MS", css: "'Trebuchet MS', 'Nunito', 'Ubuntu', sans-serif" },
  condensed: {
    mpv: isMac ? "Avenir Next Condensed Demi Bold" : "Bahnschrift SemiCondensed",
    css: "'Bahnschrift SemiCondensed', 'Roboto Condensed', 'Arial Narrow', sans-serif",
  },
};
const subtitleColors: Record<SubtitleColor, string> = { white: "#FFFFFF", yellow: "#FFE45C", cyan: "#8FE6FF", green: "#A6FF8F" };
const seekRunGapMs = 1000;
const countedSeekSeconds = 4;
const fastRate = 1.05;
const hintLifetimeMs = 900;
const releaseDelayMs = 1500;
const builtInAudioCodecs = new Set(["aac", "mp3", "opus", "vorbis", "flac"]);
const subtitlesOff = "off";
const onlineLanguagesAsked = 6;
const convertedVideoCodecs = new Set(["mpeg4", "msmpeg4v2", "msmpeg4v3", "mpeg2video", "mpeg1video", "wmv1", "wmv2", "wmv3", "vc1", "rv30", "rv40", "flv1", "h263", "theora"]);

const delayStepSeconds = 0.1;
const delayLeapSeconds = 1;
/** The soft shade above the seek bar, and the distance mpv keeps from the lower edge by itself (sub-margin-y, 54 of 720). */
const controlsShadePx = 40;
const subtitleMarginPercent = 7.5;
const keptTimings = 12;
const keptOnlineSubtitles = 30;
const noticedShiftSeconds = 0.15;
const worthTellingSeconds = 1.5;
const longestDelaySeconds = 600;
const skipOfferEndsSeconds = 2;
const skipOfferShownMs = 6000;
const activityMinSeconds = 10;
const nextPickAheadSeconds = 240;
const audioFilePattern = /\.(mka|ac3|eac3|dts|aac|flac|mp3|m4a|ogg|opus|wav)$/i;
const plainSoundFolder = /^(sound|sounds|audio|звук|озвучка|озвучки|дорожки|rus|ru|russian|rus sound|rus audio)$/i;
const maxTorrentAudio = 16;
const syncPrintSeconds = 300;
const syncLeastSeconds = 20;
const voiceStretches = [24_000 / 25_025, 25_025 / 24_000, 1000 / 1001, 1001 / 1000];
const voiceRestartMs = 350;

interface VoiceStream {
  infoHash: string;
  fileIndex: number;
  track: number;
  stretch: number;
  shift: number;
  key: string;
  guess: TrackGuess;
  release: boolean;
  url: string;
}
let windowFullscreenKept = false;
let miniWindowKept = false;

function playerClosed(): boolean {
  return useUi.getState().player === null;
}
const audioAttachWaitMs = 90_000;
const holdSpeedAfterMs = 350;
const holdSpeedRate = 2;
const stillWatchingAfter = 3;
const wheelVolumeStep = 0.05;

let unattendedEpisodes = 0;
let clockFallback = 0;
const clockFallbacks = ["audio", "desync"];
const clockCheckLeewayMs = 400;
const diagnosticsEveryMs = 30_000;
const firstDiagnosticsMs = 10_000;
const setupLogDelayMs = 4000;
const clockCheckMs = 2000;
const clockFastRatio = 1.4;
const clockJumpRatio = 12;
const clockBadChecks = 2;
const stallLogSeconds = 1.5;

const skippableChapters: { kind: "intro" | "credits" | "recap"; pattern: RegExp }[] = [
  { kind: "intro", pattern: /\b(intro|opening|op)\b|заставк|опенинг/i },
  { kind: "credits", pattern: /\b(credits|ending|ed|outro)\b|титр|эндинг/i },
  { kind: "recap", pattern: /\b(recap|previously)\b|ранее|в предыдущ/i },
];

type SkipKind = "intro" | "credits" | "recap";

interface SkipSegment {
  kind: SkipKind;
  start: number;
  end: number;
  sceneAfter: boolean;
}

const sceneAfterShortestSeconds = 15;
const menuCloseClickMs = 500;
const trailingChapter = /preview|next (episode|time)|trailer|teaser|logo|превью|анонс|следующ|трейлер|тизер|логотип/i;
const soundNeighbourOffsets = [-1, 1, -2, 2];
const soundNeighboursUsed = 3;

function skipKind(chapter: Chapter): SkipKind | null {
  return skippableChapters.find(({ pattern }) => pattern.test(chapter.title))?.kind ?? null;
}

function skipSegments(chapters: Chapter[], sound: SoundSegments | null, duration: number): SkipSegment[] {
  const segments: SkipSegment[] = chapters.flatMap((chapter) => {
    const kind = skipKind(chapter);
    if (!kind) return [];
    const sceneAfter =
      kind === "credits" &&
      duration > 0 &&
      chapter.end < duration - sceneAfterShortestSeconds &&
      chapters.some(
        (other) =>
          other.start >= chapter.end - 1 &&
          Math.min(other.end, duration) - other.start >= sceneAfterShortestSeconds &&
          !skipKind(other) &&
          !trailingChapter.test(other.title),
      );
    return [{ kind, start: chapter.start, end: chapter.end, sceneAfter }];
  });
  if (sound?.intro && !segments.some((segment) => segment.kind === "intro")) {
    segments.push({ kind: "intro", start: sound.intro.start, end: sound.intro.end, sceneAfter: false });
  }
  if (sound?.credits && !segments.some((segment) => segment.kind === "credits")) {
    segments.push({ kind: "credits", start: sound.credits.start, end: sound.credits.end, sceneAfter: sound.credits.sceneAfter });
  }
  return segments.sort((a, b) => a.start - b.start);
}

const onlineSubtitlesKey: string = import.meta.env.VITE_OPENSUBTITLES_API_KEY ?? "";
const sameReleaseFit = 2;
const sameSizeShare = 0.006;
const onlineSubtitleErrors = ["subtitles_key_invalid", "subtitles_quota", "subtitles_unavailable"] as const;

const releaseSources: [RegExp, string][] = [
  [/blu[\s._-]?ray|bd[\s._-]?rip|br[\s._-]?rip|bd[\s._-]?remux|\bremux\b|\bbd\b/i, "disc"],
  [/web[\s._-]?dl|web[\s._-]?rip|\bweb\b|\bamzn\b|\bnf\b/i, "web"],
  [/hdtv|tv[\s._-]?rip|sat[\s._-]?rip/i, "tv"],
  [/dvd/i, "dvd"],
];
const episodeMark = /^s?\d{1,2}[ex]\d{1,3}$/;

function releaseSource(name: string): string {
  return releaseSources.find(([pattern]) => pattern.test(name))?.[1] ?? "";
}

function technicalWords(name: string): Set<string> {
  return new Set(
    name
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => /\d/.test(word) && /[a-z]/.test(word) && !episodeMark.test(word)),
  );
}

function releaseFit(found: string, playing: string): number {
  const source = releaseSource(found);
  if (!source || source !== releaseSource(playing)) return 0;
  const other = technicalWords(playing);
  let shared = 0;
  for (const word of technicalWords(found)) if (other.has(word)) shared += 1;
  return 1 + shared;
}

function clampDelay(seconds: number): number {
  return Math.round(Math.min(longestDelaySeconds, Math.max(-longestDelaySeconds, seconds)) * 10) / 10;
}

function playsUnconverted(track: AudioTrackInfo): boolean {
  return builtInAudioCodecs.has(track.codec) || track.codec.startsWith("pcm_");
}
const minResumeSeconds = 15;
const originalLanguageWaitMs = 2500;
const probeWaitMs = 1500;
const heldStartLimitMs = 4000;
const originalTrackTitle = /оригинал|original|\borig\b/i;
const commentaryTrackTitle = /коммент|comment/i;
const voiceKindOrder = ["dub", "mvo", "dvo", "avo", "vo"];

function isOriginalTrack(track: AudioTrackInfo): boolean {
  return track.isOriginal || originalTrackTitle.test(track.title);
}

function bestOf(list: AudioTrackInfo[], infoOf: (track: AudioTrackInfo) => SoundInfo, preferDefault: boolean): AudioTrackInfo | undefined {
  const rank = (track: AudioTrackInfo) => {
    const kind = infoOf(track).kind ?? "";
    const place = voiceKindOrder.indexOf(kind);
    return (place < 0 ? voiceKindOrder.length : place) * 2 + (preferDefault && track.isDefault ? 0 : 1);
  };
  return [...list].sort((a, b) => rank(a) - rank(b))[0];
}
const nextEpisodeCountdownSeconds = 8;
const deadSourceMs = 25_000;
const deadSourcePlayedSeconds = 5;
const familiarAfterSeconds = 20;
const familiarCheckMs = 30_000;
const stuckEndSeconds = 1.5;
const stuckEndWaitMs = 2500;
const interpolationLimitSeconds = 1.5;
const clockStepSeconds = 0.25;
/** With the controls hidden the clock only decides about the skip button and the next episode. */
const hiddenClockStepSeconds = 0.9;
const naturalStepSeconds = 2;
const upNextTailSeconds = 40;
const upNextCountdownSeconds = 10;
const upNextMinDurationSeconds = 5 * 60;
const upNextPreloadBytes = 16 * 1024 * 1024;
const upNextTailBytes = 4 * 1024 * 1024;
const nextWarmEveryMs = 100_000;
const indexAtEnd = /\.(mp4|m4v|mov)$/i;
const silentAudioCheckDelayMs = 5000;
const settingsSaveDelayMs = 400;
const maxTorrentSubtitles = 12;
const playbackRates = [0.5, 0.75, 1, 1.25, 1.5, 2];
const subtitleScales: { label: MessageKey; value: number }[] = [
  { label: "player.subtitles.size.small", value: 0.8 },
  { label: "player.subtitles.size.normal", value: 1 },
  { label: "player.subtitles.size.large", value: 1.3 },
];

type Menu = "quality" | "audio" | "subtitles" | "speed" | "picture" | null;

function subtitleMpvProperties(font: SubtitleFont, color: SubtitleColor, background: SubtitleBackground, raise: number): [string, unknown][] {
  const box = background === "box";
  return [
    ["sub-font", subtitleFonts[font].mpv],
    ["sub-color", subtitleColors[color]],
    ["sub-border-style", box ? "background-box" : "outline-and-shadow"],
    ["sub-back-color", box ? "#B0000000" : "#00000000"],
    ["sub-border-color", "#000000"],
    ["sub-border-size", box ? 3 : background === "shadow" ? 0.6 : 2.5],
    ["sub-shadow-offset", background === "shadow" ? 2.5 : box ? 0 : 1],
    ["sub-pos", Math.round(100 - raise)],
  ];
}

function aspectRatioValue(aspect: AspectChoice): string {
  return aspect === "auto" ? "-1" : aspect;
}

interface AudioTrackLike {
  label: string;
  language: string;
  enabled: boolean;
}

interface AudioOption {
  index: number;
  label: string;
}

type VideoWithExtras = HTMLVideoElement & {
  audioTracks?: ArrayLike<AudioTrackLike>;
  webkitAudioDecodedByteCount?: number;
};

/** A subtitle that came from outside the film: from the internet, the disk, another file of the torrent or the watch party. */
interface OutsideSubtitle {
  key: string;
  label: string;
  /** As it was written, before any timing. */
  text: string;
  cues: Cue[];
  timing: SubtitleTiming;
  /** Frames a second it was made for, 0 when unknown. */
  fps: number;
  /** Made for this very file, so there is nothing to fit. */
  exact: boolean;
}

interface SubtitleOption extends SubtitleLabel {
  key: string;
  file: TorrentFile;
}


function readAudioOptions(video: VideoWithExtras): { options: AudioOption[]; selected: number } {
  const tracks = video.audioTracks;
  if (!tracks || tracks.length < 2) return { options: [], selected: 0 };
  const options: AudioOption[] = [];
  let selected = 0;
  for (let index = 0; index < tracks.length; index++) {
    const track = tracks[index];
    if (track.enabled) selected = index;
    const name = [track.label, track.language].filter(Boolean).join(" · ");
    options.push({ index, label: name || t("player.track", { number: index + 1 }) });
  }
  return { options, selected };
}

function showsSignsOnly(track: SubtitleTrackInfo): boolean {
  return track.isForced || /forced|форсир|надпис/i.test(track.title);
}

function embeddedSubtitleLabel(track: SubtitleTrackInfo, locale: string): string {
  return languageName(languageCode(track.language), locale) || track.title || t("player.track", { number: track.index + 1 });
}

function TrackRow({
  lead,
  name,
  note,
  on,
  busy,
  disabled,
  title,
  onClick,
  accent,
  trailing,
}: {
  lead: React.ReactNode;
  name: string;
  note?: string;
  on?: boolean;
  busy?: boolean;
  disabled?: boolean;
  title?: string;
  onClick?: () => void;
  accent?: boolean;
  trailing?: React.ReactNode;
}) {
  return (
    <button className={`track ${on ? "is-on" : ""} ${accent ? "track--accent" : ""}`} title={title} disabled={disabled} onClick={onClick}>
      <span className="track__lead">{lead}</span>
      <span className="track__text">
        <strong>{name}</strong>
        {note && <small>{note}</small>}
      </span>
      {trailing}
      {busy ? <LoaderCircle size={15} className="spin" /> : on ? <Check size={16} /> : null}
    </button>
  );
}

interface SoundRow {
  key: string;
  voice: VoiceLike;
  name: string;
  codec: string;
  codecFull: string;
  layout: string;
  lossless: boolean;
  origin: string;
  ready: boolean;
  on: boolean;
  busy: boolean;
  health?: PickHealth;
  title?: string;
  pick: () => void;
}

function ReleaseVoices({ voices, locale }: { voices: ReleaseVoice[]; locale: string }) {
  const groups = voiceGroups(voices, locale);
  if (groups.length === 0) return null;
  return (
    <span className="release-row__voices">
      {groups.map((group) => (
        <span key={group.code} className="release-row__voice">
          <LanguageFlag code={group.code} />
          <span>
            {group.kinds}
            {group.authors && <small>{group.kinds ? ` · ${group.authors}` : group.authors}</small>}
          </span>
        </span>
      ))}
    </span>
  );
}

function ReleaseList({
  entry,
  releases,
  busy,
  locale,
  series,
  onPick,
}: {
  entry: { status: string } | undefined;
  releases: PickCandidate[];
  busy: string | null;
  locale: string;
  series: boolean;
  onPick: (candidate: PickCandidate) => void;
}) {
  if (!entry || entry.status === "searching") {
    return (
      <div className="player__menu-note">
        <LoaderCircle size={14} className="spin" />
        {t("stage.pick.searching")}
      </div>
    );
  }
  if (releases.length === 0) return <div className="player__menu-note">{t("player.release.none")}</div>;
  return (
    <>
      {releases.map((candidate) => {
        const badge = pictureBadge(candidate.resolution, candidate.quality);
        const origin = sourceName(candidate.quality);
        const whole = candidate.sizeBytes > 0 ? formatBytes(candidate.sizeBytes) : candidate.sizeText;
        const perUnit = series && (candidate.units ?? 0) > 1 && candidate.sizeBytes > 0;
        const cut = releaseCut(candidate.title);
        return (
          <button key={candidate.id} className="release-row" title={candidate.title} disabled={busy !== null} onClick={() => onPick(candidate)}>
            <span className={`release-row__badge release-row__badge--${badge.tone}`}>{badge.label}</span>
            <span className="release-row__body">
              <span className="release-row__head">
                <strong title={origin.note}>{origin.name || t("common.video")}</strong>
                {(candidate.marks ?? []).map((mark) => (
                  <em key={mark}>{mark}</em>
                ))}
                {cut && <em className="release-row__cut">{cutName(cut)}</em>}
                {candidate.source && candidate.source !== "rutracker" && <em className="release-row__source">{sourceNames[candidate.source]}</em>}
                <span className="release-row__size" title={perUnit ? t("release.wholeSize", { size: whole }) : undefined}>
                  {perUnit ? t("release.aboutPerEpisode", { size: formatBytes(candidate.sizeBytes / candidate.units) }) : whole}
                </span>
              </span>
              <ReleaseVoices voices={candidate.voiceTracks ?? []} locale={locale} />
              {candidate.donorId ? (
                <span className="release-row__note">{t("release.voiceFromOther")}</span>
              ) : candidate.original ? (
                <span className="release-row__note">{t("release.originalOnly")}</span>
              ) : null}
            </span>
            <span className={`release-row__seeds release-row__seeds--${candidate.health}`} title={tn("stage.pick.seeds", candidate.seeds)}>
              {busy === candidate.id ? (
                <LoaderCircle size={15} className="spin" />
              ) : (
                <>
                  <span>
                    <ArrowUp size={13} />
                    {candidate.seeds.toLocaleString(locale)}
                  </span>
                  <small>{t("release.seeds.label")}</small>
                </>
              )}
            </span>
          </button>
        );
      })}
    </>
  );
}

interface AudioFileOption {
  file: TorrentFile;
  label: string;
}

function audioFileLabel(path: string, videoStem: string): string {
  const parts = path.replace(/\\/g, "/").split("/");
  const folders = parts.slice(0, -1).filter((folder) => !plainSoundFolder.test(folder.trim()));
  const folder = folders[folders.length - 1];
  if (folder && parts.length > 2) return folder;
  const name = baseName(path);
  const extension = (/\.([^.]+)$/.exec(name)?.[1] ?? "").toUpperCase();
  const stem = name.replace(/\.[^.]+$/, "");
  const rest = videoStem && stem.toLowerCase().startsWith(videoStem) ? stem.slice(videoStem.length).replace(/^[\s._\-[\]()]+|[\s._\-[\]()]+$/g, "") : stem;
  return rest ? rest : t("player.voice.separate", { format: extension });
}

function torrentAudioFiles(files: TorrentFile[], videoFileName: string, episode: number | undefined): AudioFileOption[] {
  const audio = files.filter((file) => audioFilePattern.test(file.path));
  if (audio.length === 0) return [];
  const stem = videoFileName.replace(/\.[^.]+$/, "").toLowerCase();
  let matching = audio.filter((file) => baseName(file.path).toLowerCase().startsWith(stem));
  if (matching.length === 0 && episode !== undefined) {
    const wanted = parseEpisode(videoFileName).episode ?? episode;
    matching = audio.filter((file) => parseEpisode(file.path).episode === wanted);
  }
  if (matching.length === 0 && episode === undefined) matching = audio;
  const labelled = matching.slice(0, maxTorrentAudio).map((file) => ({ file, label: audioFileLabel(file.path, stem) }));
  return labelled.map((option, index) =>
    labelled.some((other, at) => at !== index && other.label === option.label) ? { ...option, label: `${option.label} ${index + 1}` } : option,
  );
}

function torrentSubtitleFiles(files: TorrentFile[], videoFileName: string): TorrentFile[] {
  const subtitles = files.filter((file) => isSubtitleFile(file.path));
  const stem = videoFileName.replace(/\.[^.]+$/, "").toLowerCase();
  const matching = subtitles.filter((file) => baseName(file.path).toLowerCase().startsWith(stem));
  if (matching.length > 0) return matching;
  return subtitles.length <= maxTorrentSubtitles ? subtitles : [];
}

/** Labels end with their key, "Aspect ratio (V)", which means nothing on a tablet. */
function withoutKey(label: string): string {
  return isAndroid ? label.replace(/ \([^)]*\)$/, "") : label;
}

async function setWindowFullscreen(fullscreen: boolean, fallback: HTMLElement | null): Promise<void> {
  if (isAndroid) {
    await backend.deviceFullscreen(fullscreen);
    return;
  }
  if (isDesktop) {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().setFullscreen(fullscreen);
    return;
  }
  if (fullscreen) await fallback?.requestFullscreen?.();
  else if (document.fullscreenElement) await document.exitFullscreen();
}

function PieceMap({ pieces }: { pieces: number[] }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    canvas.width = pieces.length;
    canvas.height = 1;
    context.clearRect(0, 0, canvas.width, 1);
    pieces.forEach((value, index) => {
      if (value === 0) return;
      context.fillStyle = `rgba(255, 255, 255, ${(value / 255).toFixed(3)})`;
      context.fillRect(index, 0, 1, 1);
    });
  }, [pieces]);
  return <canvas ref={canvasRef} className="seek__pieces" aria-hidden="true" />;
}

function SeekPreview({ time, thumbnail }: { time: number; thumbnail: (seconds: number) => Promise<string> }) {
  const [src, setSrc] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      void thumbnail(time).then((url) => {
        if (!cancelled) setSrc(url);
      });
    }, thumbnailHoverDelayMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [time, thumbnail]);
  if (!src) return null;
  return (
    <img
      className={`seek__preview ${shown ? "is-shown" : ""}`}
      src={src}
      alt=""
      draggable={false}
      onLoad={() => setShown(true)}
      onError={() => setShown(false)}
    />
  );
}

interface ScrubReadoutHandle {
  show: (scrub: { time: number; from: number } | null) => void;
}

/** Where a sideways swipe would take the film. It keeps its own state: the finger moves far more often than the player should draw. */
function ScrubReadout({ ref, thumbnail }: { ref: Ref<ScrubReadoutHandle>; thumbnail: ((seconds: number) => Promise<string>) | null }) {
  const [scrub, show] = useState<{ time: number; from: number } | null>(null);
  useImperativeHandle(ref, () => ({ show }), []);
  if (!scrub) return null;
  return (
    <div className="player__scrub">
      {thumbnail && <SeekPreview time={Math.round(scrub.time / scrubPreviewStepSeconds) * scrubPreviewStepSeconds} thumbnail={thumbnail} />}
      <strong>{formatClock(scrub.time)}</strong>
      <span>
        {scrub.time >= scrub.from ? "+" : "−"}
        {formatClock(Math.abs(scrub.time - scrub.from))}
      </span>
    </div>
  );
}

function SeekBar({
  current,
  duration,
  buffered,
  pieces,
  chapters,
  advancing,
  rate,
  thumbnail,
  onSeek,
  onHold,
}: {
  current: number;
  duration: number;
  buffered: { start: number; end: number }[];
  pieces: number[] | null;
  chapters: Chapter[];
  advancing: boolean;
  rate: number;
  thumbnail: ((seconds: number) => Promise<string>) | null;
  onSeek: (time: number) => void;
  onHold: (held: boolean) => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLSpanElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const anchor = useRef({ time: current, at: performance.now() });
  const previewStep = Math.max(thumbnailMinStepSeconds, duration / thumbnailBuckets);
  const previewAt = (ratio: number) => Math.min(Math.max(0, duration - 1), Math.round((ratio * duration) / previewStep) * previewStep);

  useEffect(() => {
    anchor.current = { time: current, at: performance.now() };
  }, [current]);

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const safe = duration > 0 ? duration : 1;
    const paint = (time: number) => track.style.setProperty("--played", String(Math.min(1, Math.max(0, time / safe))));
    if (drag !== null) {
      track.style.setProperty("--played", String(drag));
      return;
    }
    if (!advancing) {
      paint(current);
      return;
    }
    let frame = 0;
    const step = () => {
      const { time, at } = anchor.current;
      const elapsed = Math.min(interpolationLimitSeconds, (performance.now() - at) / 1000);
      paint(time + elapsed * rate);
      frame = requestAnimationFrame(step);
    };
    step();
    return () => cancelAnimationFrame(frame);
  }, [advancing, rate, duration, drag, current]);

  const ratioAt = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return 0;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };

  // Near its ends the bar has no room for a centred tooltip, and the screen would cut it off.
  useLayoutEffect(() => {
    const tooltip = tooltipRef.current;
    const width = trackRef.current?.clientWidth ?? 0;
    if (!tooltip || hover === null || width === 0) return;
    const half = Math.min(tooltip.offsetWidth, width) / 2;
    tooltip.style.left = `${Math.min(width - half, Math.max(half, hover * width))}px`;
  });

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const ratio = ratioAt(event.clientX);
    setHover(ratio);
    setDrag(ratio);
    onHold(true);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary) return;
    const ratio = ratioAt(event.clientX);
    setHover(ratio);
    if (drag !== null) setDrag(ratio);
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag === null || !event.isPrimary) return;
    onSeek(ratioAt(event.clientX) * duration);
    setDrag(null);
    onHold(false);
  };
  // Android takes the finger over for its own gestures: the film stays where it was.
  const onPointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag === null || !event.isPrimary) return;
    setDrag(null);
    setHover(null);
    onHold(false);
  };

  const safeDuration = duration > 0 ? duration : 1;

  return (
    <div
      className={`seek ${drag !== null ? "is-dragging" : ""}`}
      ref={trackRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onPointerLeave={() => setHover(null)}
    >
      <div className="seek__track">
        {pieces && <PieceMap pieces={pieces} />}
        {buffered.map((range) => (
          <i
            key={range.start}
            className="seek__buffered"
            style={{ left: `${(range.start / safeDuration) * 100}%`, width: `${((range.end - range.start) / safeDuration) * 100}%` }}
          />
        ))}
        <i className="seek__played" />
        {chapters.slice(1).map((chapter) => (
          <i key={chapter.start} className="seek__chapter" style={{ left: `${(chapter.start / safeDuration) * 100}%` }} />
        ))}
        <i className="seek__thumb" />
      </div>
      {hover !== null && duration > 0 && (
        <span className={`seek__tooltip ${thumbnail ? "has-preview" : ""}`} ref={tooltipRef}>
          {thumbnail && <SeekPreview time={previewAt(drag ?? hover)} thumbnail={thumbnail} />}
          {formatClock((drag ?? hover) * duration)}
          {(() => {
            const chapter = chapters.find((item) => hover * duration >= item.start && hover * duration < item.end);
            return chapter?.title ? <small>{chapter.title}</small> : null;
          })()}
        </span>
      )}
    </div>
  );
}

function PlayerView({ session, placement, onReturn }: { session: PlayerSession; placement: Placement; onReturn: () => void }) {
  const onPage = useSettings((state) => state.playerPlacement === "page");
  const hovered = useRef(false);
  const videoRef = useRef<VideoWithExtras>(null);
  const partyRef = useRef<PartyControls | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => root.style.setProperty("--player-height", `${root.clientHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, []);
  const closePlayer = useUi((state) => state.closePlayer);
  const play = useUi((state) => state.play);
  const toast = useUi((state) => state.toast);
  const settings = useSettings();
  const { t, language, locale } = useT();

  const stored = useLibrary((state) => state.sources[session.unitKey]);
  const allSources = useLibrary((state) => state.sources);
  const sources = useMemo(() => sortSources(stored ?? []), [stored]);
  const [sourceId, setSourceId] = useState(
    () =>
      pickInitialSource(sources, session.preferredSourceId, settings.preferredQuality, useLibrary.getState().preferences[titleKey(session.title.type, session.title.id)]?.lastTorrent)?.id,
  );
  const source = sources.find((item) => item.id === sourceId) ?? sources[0];
  const torrent = useTorrents((state) => (source ? state.byHash[source.infoHash] : undefined));

  const [url, setUrl] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(true);
  const [current, setCurrent] = useState(0);
  const shownTime = useRef(0);
  /** The film plays and nothing of the interface is on the screen. */
  const watchingOnly = useRef(false);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState<{ start: number; end: number }[]>([]);
  const [failed, setFailed] = useState(false);
  const [silentAudio, setSilentAudio] = useState(false);
  const [ended, setEnded] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [menu, setMenu] = useState<Menu>(null);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [fullscreen, setFullscreen] = useState(() => windowFullscreenKept && !playerClosed());
  useEffect(() => {
    windowFullscreenKept = fullscreen;
  }, [fullscreen]);
  const [rate, setRate] = useState(() => useLibrary.getState().preferences[titleKey(session.title.type, session.title.id)]?.rate ?? 1);
  const [audio, setAudio] = useState<{ options: AudioOption[]; selected: number }>({ options: [], selected: 0 });
  const [cues, setCues] = useState<Cue[]>([]);
  const [subtitleKey, setSubtitleKey] = useState<string | null>(null);
  const [subtitleLabel, setSubtitleLabel] = useState("");
  const [resolution, setResolution] = useState("");
  const [volume, setVolume] = useState(settings.volume);
  const [muted, setMuted] = useState(settings.muted);
  const externalPlayer = useAsync(getAppInfo, []).data?.externalPlayer ?? null;

  const [metadataReady, setMetadataReady] = useState(false);
  const mpvChoice = useMpvMode();
  const usingMpv = mpvChoice.mode === "ready";
  const mpvPlayer = useMpvVideo(usingMpv);
  if (usingMpv) (videoRef as { current: VideoWithExtras | null }).current = mpvPlayer.video as unknown as VideoWithExtras;
  const htmlMedia = useMediaTracks(mpvChoice.mode === "unavailable" || usingMpv ? (source ?? null) : null);
  const probed = htmlMedia.tracks;
  const mpvTracks = useMemo(() => {
    const own = mpvPlayer.tracks;
    if (!own || !probed || probed.audio.length !== own.audio.length) return own;
    return { ...own, audio: own.audio.map((track, index) => ({ ...track, isOriginal: probed.audio[index].isOriginal })) };
  }, [mpvPlayer.tracks, probed]);
  const media: MediaTracksState = usingMpv
    ? { tracks: mpvTracks, ffmpegInstalled: true, installing: false, installProgress: 0, installBytes: 0, installFailed: false, install: () => undefined }
    : htmlMedia;
  const titleDetails = useAsync(() => tmdb.details(session.title.type, session.title.id), [session.title.type, session.title.id]);
  const originalLanguage = languageCode(titleDetails.data?.language);
  const [originalWaitOver, setOriginalWaitOver] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setOriginalWaitOver(true), originalLanguageWaitMs);
    return () => clearTimeout(timer);
  }, []);
  const originalSettled = !titleDetails.loading || originalWaitOver;
  const [startHeld, setStartHeld] = useState(false);
  const [outsideSubtitle, setOutsideSubtitle] = useState<OutsideSubtitle | null>(null);
  const externalSubtitle = useRef<OutsideSubtitle | null>(null);
  externalSubtitle.current = outsideSubtitle;
  const [outsideSecond, setOutsideSecond] = useState<OutsideSubtitle | null>(null);
  const secondOutside = useRef<OutsideSubtitle | null>(null);
  secondOutside.current = outsideSecond;
  const outsideTracks = useRef<Record<SubtitleSlot, number | null>>({ main: null, second: null });
  /** Adding a track takes mpv a moment, so changes to a line wait for each other. */
  const outsideTurn = useRef<Record<SubtitleSlot, Promise<void>>>({ main: Promise.resolve(), second: Promise.resolve() });
  /** Which of the two lines the menu and the search are about. */
  const [subtitleSlot, setSubtitleSlot] = useState<SubtitleSlot>("main");
  const [editorShown, setEditorShown] = useState(false);
  const [mpvTexts, setMpvTexts] = useState<Record<SubtitleSlot, string>>({ main: "", second: "" });
  const [filmFps, setFilmFps] = useState(0);
  const [aligner, setAligner] = useState<SubtitleSlot | null>(null);
  const [audioTrack, setAudioTrack] = useState<number | null>(null);
  const [convertedTrack, setConvertedTrack] = useState<number | null>(null);
  const [embeddedSubtitle, setEmbeddedSubtitle] = useState<number | null>(null);
  const preferencesKey = titleKey(session.title.type, session.title.id);
  const preferences = useLibrary((state) => state.preferences[preferencesKey]);
  const rememberForTitle = useLibrary((state) => state.setTitlePreferences);
  const [subtitleDelay, setSubtitleDelay] = useState(preferences?.subtitleDelay ?? 0);
  const [audioDelay, setAudioDelay] = useState(preferences?.audioDelay ?? 0);
  const audioDelayNow = useRef(audioDelay);
  audioDelayNow.current = audioDelay;
  const [voiceAt, setVoiceAt] = useState(0);
  const [filterStretch, setFilterStretch] = useState(1);
  const [filtersBroken, setFiltersBroken] = useState(() => audioFiltersBroken());
  const [stretchBroken, setStretchBroken] = useState(false);
  const filterAsked = useRef<{ mode: AudioMode; stretch: number }>({ mode: "off", stretch: 1 });
  const voiceStream = useRef<VoiceStream | null>(null);
  const voiceRestart = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const startVoiceNow = useRef<(stream: VoiceStream, at: number) => Promise<void>>(async () => undefined);
  const chapters = media.tracks?.chapters ?? [];

  const [conversionStart, setConversionStart] = useState<number | null>(null);
  const conversionRef = useRef<number | null>(null);
  conversionRef.current = conversionStart;
  const statedLength = useRef(0);
  statedLength.current = media.tracks?.duration ?? 0;
  const filmTime = useCallback(() => (conversionRef.current ?? 0) + (videoRef.current?.currentTime ?? 0), []);
  const filmLength = useCallback(
    () => (conversionRef.current !== null ? statedLength.current : (videoRef.current?.duration ?? 0)),
    [],
  );
  const heardConverted = usingMpv || conversionStart !== null ? null : (convertedTrack ?? (audioDelay !== 0 ? audioTrack : null));
  const pickedAudio = useRef(false);
  const audioTrackNow = useRef(audioTrack);
  audioTrackNow.current = audioTrack;
  const subtitlesDecided = useRef(false);
  const [hint, setHint] = useState<{ text: string; id: number } | null>(null);
  const { at: sleepAt, set: setSleepAt } = useSleepTimer();
  /** Whether the next episode may start by itself. */
  const goesOn = settings.autoNextEpisode && sleepAt !== "end";
  useSleep(() => videoRef.current, volume, () => toast(t("player.sleep.done"), "info"));
  const [onlinePanel, setOnlinePanel] = useState(false);
  const [hotkeysShown, setHotkeysShown] = useState(false);
  const [onlineLanguage, setOnlineLanguage] = useState("");
  const [onlineSearched, setOnlineSearched] = useState<string[]>([]);
  const [statsShown, setStatsShown] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [aspect, setAspect] = useState<AspectChoice>("auto");
  const [secondary, setSecondary] = useState<{ key: string; label: string } | null>(null);
  const [secondaryCues, setSecondaryCues] = useState<Cue[]>([]);
  const [secondDelay, setSecondDelay] = useState(0);
  const [secondaryEmbedded, setSecondaryEmbedded] = useState<number | null>(null);
  const [pieces, setPieces] = useState<number[] | null>(null);
  const [sessionQuality, setSessionQuality] = useState<VideoQuality>(settings.videoQuality);
  const [slowSource, setSlowSource] = useState(false);
  const [slowDismissed, setSlowDismissed] = useState(false);
  const lastSeekAt = useRef(0);

  const resumeAt = useRef<number>(
    (() => {
      const saved = useLibrary.getState().progress[session.unitKey];
      return saved && !isWatched(saved) && saved.position >= minResumeSeconds ? saved.position : 0;
    })(),
  );
  const playedSeconds = useRef<number>(
    (() => {
      const saved = useLibrary.getState().progress[session.unitKey];
      if (!saved || (saved.duration === 1 && saved.position === 1)) return 0;
      return saved.played ?? saved.position;
    })(),
  );
  const lastPlayedAt = useRef<number | null>(null);
  const skippedSeconds = useRef(0);
  const fastSeconds = useRef(0);
  const introSeconds = useRef(0);
  const segmentSkip = useRef(false);
  const heardTracks = useRef<{ audio: string; subtitles: boolean }>({ audio: "", subtitles: false });

  const seasonEpisodes = useAsync(
    () => (session.season !== undefined ? tmdb.season(session.title.id, session.season) : Promise.resolve([])),
    [session.title.id, session.season],
  );
  const regularSeasons = useMemo(
    () =>
      (titleDetails.data?.seasons ?? [])
        .map((season) => season.seasonNumber)
        .filter((number) => number > 0)
        .sort((a, b) => a - b),
    [titleDetails.data],
  );
  const playerLayout = useAsync(
    () =>
      titleDetails.data ? episodeLayout(session.title.id, titleDetails.data.seasons, titleDetails.data.isAnime) : Promise.resolve(null),
    [session.title.id, titleDetails.data],
  );
  const episodeText = useCallback(
    (season: number | undefined, episode: number | undefined) =>
      playerLayout.data && season !== undefined && inLayout(playerLayout.data, season)
        ? t("tracker.long.single", { episode: episode ?? "" })
        : t("common.seasonEpisode", { season: season ?? "", episode: episode ?? "" }),
    [playerLayout.data],
  );
  const seasonPlace = session.season === undefined ? -1 : regularSeasons.indexOf(session.season);
  const seasonAfter = seasonPlace >= 0 ? regularSeasons[seasonPlace + 1] : undefined;
  const seasonBefore = seasonPlace > 0 ? regularSeasons[seasonPlace - 1] : undefined;
  const inSeason = seasonEpisodes.data ?? [];
  const laterInSeason = session.episode === undefined ? [] : inSeason.filter((episode) => episode.episode > session.episode!);
  const earlierInSeason = session.episode === undefined ? [] : inSeason.filter((episode) => episode.episode < session.episode!);
  const needAfter = seasonEpisodes.data !== null && seasonEpisodes.data !== undefined && laterInSeason.length === 0 && seasonAfter !== undefined;
  const needBefore = seasonEpisodes.data !== null && seasonEpisodes.data !== undefined && earlierInSeason.length === 0 && seasonBefore !== undefined;
  const afterEpisodes = useAsync(
    () => (needAfter ? tmdb.season(session.title.id, seasonAfter!) : Promise.resolve([] as Episode[])),
    [session.title.id, needAfter, seasonAfter],
  );
  const beforeEpisodes = useAsync(
    () => (needBefore ? tmdb.season(session.title.id, seasonBefore!) : Promise.resolve([] as Episode[])),
    [session.title.id, needBefore, seasonBefore],
  );
  const hasSource = useCallback(
    (episode: Episode) => (allSources[unitKey("tv", session.title.id, episode.season, episode.episode)] ?? []).length > 0,
    [allSources, session.title.id],
  );
  const nextCandidate = useMemo<Episode | null>(() => {
    if (session.episode === undefined) return null;
    const sameSeason = [...laterInSeason].sort((a, b) => a.episode - b.episode)[0];
    if (sameSeason) return sameSeason;
    return [...(afterEpisodes.data ?? [])].sort((a, b) => a.episode - b.episode)[0] ?? null;
  }, [laterInSeason, afterEpisodes.data, session.episode]);
  const previousCandidate = useMemo<Episode | null>(() => {
    if (session.episode === undefined) return null;
    const sameSeason = [...earlierInSeason].sort((a, b) => b.episode - a.episode)[0];
    if (sameSeason) return sameSeason;
    return [...(beforeEpisodes.data ?? [])].sort((a, b) => b.episode - a.episode)[0] ?? null;
  }, [earlierInSeason, beforeEpisodes.data, session.episode]);
  const nextEpisode = nextCandidate && hasSource(nextCandidate) ? nextCandidate : null;
  const previousEpisode = previousCandidate && hasSource(previousCandidate) ? previousCandidate : null;
  const [episodesShown, setEpisodesShown] = useState(false);

  const soundNeighbours = useMemo<PrintTarget[]>(() => {
    if (session.season === undefined || session.episode === undefined || !source) return [];
    const found: PrintTarget[] = [];
    for (const offset of soundNeighbourOffsets) {
      const list = sortSources(allSources[unitKey("tv", session.title.id, session.season, session.episode + offset)] ?? []);
      const pick = list.find((item) => item.infoHash === source.infoHash) ?? pickInitialSource(list, undefined, settings.preferredQuality);
      if (pick && found.length < soundNeighboursUsed) found.push({ infoHash: pick.infoHash, fileIndex: pick.fileIndex });
    }
    return found;
  }, [allSources, session.title.id, session.season, session.episode, source, settings.preferredQuality]);
  const chapterKinds = new Set(chapters.map(skipKind));
  const soundSegments = useSoundSegments({
    enabled: settings.soundSegments && metadataReady,
    target: source ? { infoHash: source.infoHash, fileIndex: source.fileIndex } : null,
    neighbours: soundNeighbours,
    duration,
    current,
    startAt: resumeAt.current,
    playing,
    buffering,
    needIntro: !chapterKinds.has("intro"),
    needCredits: !chapterKinds.has("credits"),
  });
  const segments = useMemo(() => skipSegments(chapters, soundSegments, duration), [chapters, soundSegments, duration]);
  const skippable = segments.find((segment) => current >= segment.start && current < segment.end - skipOfferEndsSeconds);

  const subtitleOptions = useMemo<SubtitleOption[]>(() => {
    if (!torrent || !source) return [];
    return torrentSubtitleFiles(torrent.files, source.fileName)
      .map((file) => ({
        file,
        key: `torrent:${file.index}`,
        ...describeSubtitleFile(baseName(file.path), source.fileName),
      }))
      .sort(compareSubtitleLabels);
  }, [torrent, source]);


  useEffect(() => {
    if (!source) return;
    let cancelled = false;
    setUrl(null);
    setFailed(false);
    setSilentAudio(false);
    setBuffering(true);
    setMetadataReady(false);
    setConversionStart(null);
    setAudioTrack(null);
    setConvertedTrack(null);
    setEmbeddedSubtitle(null);
    pickedAudio.current = false;
    subtitlesDecided.current = externalSubtitle.current !== null;
    void streamUrl(source.infoHash, source.fileIndex).then((value) => {
      if (!cancelled) setUrl(value);
    });
    return () => {
      cancelled = true;
    };
  }, [source?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (conversionStart === null || !source) return;
    let cancelled = false;
    void convertedStreamUrl(source.infoHash, source.fileIndex, audioTrack ?? 0, conversionStart).then((value) => {
      if (!cancelled) setUrl(value);
    });
    return () => {
      cancelled = true;
    };
  }, [conversionStart, audioTrack, source?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const video = videoRef.current;
    if (!(video instanceof HTMLMediaElement)) return;
    // WebKit keeps a detached <video> loading (and re-polling an HLS playlist, which restarts the conversion) until its source is cleared.
    return () => {
      video.removeAttribute("src");
      video.load();
    };
  }, [url]);

  const startConversion = useCallback(() => {
    setFailed(false);
    setBuffering(true);
    setConversionStart(resumeAt.current > 0 ? resumeAt.current : filmTime());
  }, [filmTime]);

  // WebKit on macOS stalls on containers it can't open (MKV, AVI...) instead of firing an error, so convert those up front.
  const unplayablePicture =
    convertedVideoCodecs.has(media.tracks?.videoCodec ?? "") || (isMac && !/\.(mp4|m4v|mov)$/i.test(source?.fileName ?? ""));
  useEffect(() => {
    if (!usingMpv && conversionStart === null && media.tracks && (unplayablePicture || failed)) startConversion();
  }, [media.tracks, unplayablePicture, failed]); // eslint-disable-line react-hooks/exhaustive-deps

  const switchToBuiltIn = useCallback(() => {
    const position = filmTime();
    if (position > 1) resumeAt.current = position;
    mpvChoice.fallBack();
    setFailed(false);
    toast(t("player.mpv.fallback"), "info");
  }, [mpvChoice, filmTime, toast, t]);

  const loadedUrl = useRef<string | null>(null);
  useEffect(() => {
    if (!usingMpv || !url || loadedUrl.current === url) return;
    loadedUrl.current = url;
    const wanted = wantedAudioLanguage(preferences, originalLanguage) || originalLanguage;
    void mpv.set("alang", wanted ? [wanted, ...threeLetterCodes(wanted)].join(",") : "").catch(() => undefined);
    mpvPlayer.video.prime(volume, muted, rate);
    setStartHeld(true);
    void mpvPlayer.video.load(url, resumeAt.current, true).catch((error) => {
      report("player", "journal.mpv.play", error);
      setStartHeld(false);
      if (String(error).includes("mpv_start_failed") || String(error).includes("mpv_gone")) {
        switchToBuiltIn();
        return;
      }
      setFailed(true);
      setBuffering(false);
    });
  }, [usingMpv, url]); // eslint-disable-line react-hooks/exhaustive-deps

  const releaseStart = useCallback(() => {
    setStartHeld((held) => {
      if (held) void mpvPlayer.video.play();
      return false;
    });
  }, [mpvPlayer.video]);

  useEffect(() => {
    if (!startHeld || !metadataReady) return;
    const timer = setTimeout(releaseStart, heldStartLimitMs);
    return () => clearTimeout(timer);
  }, [startHeld, metadataReady, releaseStart]);

  const generation = mpvPlayer.generation;
  const [clockStep, setClockStep] = useState(clockFallback);
  useEffect(() => {
    if (!usingMpv) return;
    const smooth = mpv.smoothMotion && settings.smoothMotion && clockStep === 0;
    if (mpv.smoothMotion) void mpv.set("interpolation", smooth).catch(() => undefined);
    const sync = clockStep > 0 ? clockFallbacks[clockStep - 1] : smooth ? "display-resample" : "audio";
    void mpv.set("video-sync", sync).catch(() => undefined);
  }, [usingMpv, settings.smoothMotion, generation, clockStep]);

  useEffect(() => {
    if (usingMpv) void mpv.set("audio-delay", audioDelay + voiceAt).catch(() => undefined);
  }, [usingMpv, audioDelay, voiceAt, generation]);

  useEffect(() => {
    if (usingMpv) void mpv.set("sub-scale", settings.subtitleScale).catch(() => undefined);
  }, [usingMpv, settings.subtitleScale, generation]);

  useEffect(() => {
    if (!usingMpv) return;
    for (const [name, value] of subtitleMpvProperties(settings.subtitleFont, settings.subtitleColor, settings.subtitleBackground, settings.subtitlePosition)) {
      void mpv.set(name, value).catch(() => undefined);
    }
  }, [usingMpv, settings.subtitleFont, settings.subtitleColor, settings.subtitleBackground, settings.subtitlePosition, generation]);

  const onBattery = useOnBattery();
  const hot = useHot();
  const wantedQuality: VideoQuality =
    hot && settings.autoSimplify ? "fast" : onBattery && settings.saveBattery && !isAndroid && settings.videoQuality === "high" ? "balanced" : settings.videoQuality;
  useEffect(() => setSessionQuality(wantedQuality), [wantedQuality]);

  useEffect(() => {
    if (!usingMpv) return;
    for (const [name, value] of qualityProperties[sessionQuality]) void mpv.set(name, value).catch(() => undefined);
  }, [usingMpv, sessionQuality, generation]);

  const [upscaleDropped, setUpscaleDropped] = useState(false);
  const videoHeight = Number(resolution.split("×")[1] ?? 0);
  const animeTitle = titleDetails.data?.isAnime ?? false;
  const upscaleLevel: AnimeUpscale =
    usingMpv && animeTitle && !upscaleDropped && (videoHeight === 0 || videoHeight <= upscaleMaxHeight) ? settings.animeUpscale : "off";

  useEffect(() => {
    if (!usingMpv) return;
    void mpv.upscale(upscaleLevel).catch(() => undefined);
  }, [usingMpv, upscaleLevel, generation]);
  // Until it is known whether this is anime, a wish to upscale it counts: a film is better started where it stays.
  const mayUpscale = settings.animeUpscale !== "off" && (titleDetails.loading || upscaleLevel !== "off");
  useEffect(() => {
    if (!isAndroid) return;
    void backend.deviceSystemPicture(systemFilms(settings, mayUpscale)).catch(() => undefined);
  }, [settings.systemPicture, settings.videoQuality, mayUpscale]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (hot && usingMpv && settings.autoSimplify) toast(t("player.heat"), "info");
  }, [hot]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!usingMpv) return;
    const mode = filtersBroken ? "off" : settings.audioMode;
    const stretch = stretchBroken ? 1 : filterStretch;
    filterAsked.current = { mode, stretch };
    void mpv.audioFilter(mode, stretch).catch(() => undefined);
  }, [usingMpv, settings.audioMode, filterStretch, generation, filtersBroken, stretchBroken]);

  useEffect(() => {
    if (!usingMpv) return;
    let stop: (() => void) | undefined;
    let gone = false;
    void mpv
      .onEvent((event) => {
        if (event.event !== "audio-filter-failed") return;
        const asked = filterAsked.current;
        const first = !audioFiltersBroken();
        if (asked.mode !== "off") {
          noteAudioFiltersBroken();
          setFiltersBroken(true);
        } else if (asked.stretch !== 1) {
          setStretchBroken(true);
        }
        void backend.appLog(`player: the sound filter failed (mode ${asked.mode}, stretch ${asked.stretch}), playing without it`);
        void mpv
          .audioFilter("off")
          .catch(() => undefined)
          .then(() => {
            const picked = pickedAudio.current && audioTrackNow.current !== null ? mpvPlayer.video.audioId(audioTrackNow.current) : null;
            return mpv.set("aid", picked ?? "auto").catch(() => undefined);
          });
        if (asked.mode === "off") return;
        if (useSettings.getState().audioMode !== "off") useSettings.getState().patch({ audioMode: "off" });
        if (first) toast(t("player.audio.mode.unsupported"), "info");
      })
      .then((unlisten) => {
        if (gone) unlisten();
        else stop = unlisten;
      });
    return () => {
      gone = true;
      stop?.();
    };
  }, [usingMpv]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!usingMpv) return;
    void mpv.set("video-zoom", Math.log2(zoom)).catch(() => undefined);
    void mpv.set("video-aspect-override", aspectRatioValue(aspect)).catch(() => undefined);
  }, [usingMpv, zoom, aspect, generation]);

  useEffect(() => {
    if (!isDesktop || !source) return;
    let cancelled = false;
    const load = async () => {
      if (fileProgress(useTorrents.getState().byHash[source.infoHash], source.fileIndex) >= 1) {
        if (!cancelled) setPieces(null);
        return;
      }
      try {
        const map = await backend.torrentFileMap(source.infoHash, source.fileIndex, pieceBuckets);
        if (!cancelled) setPieces(map);
      } catch {
        if (!cancelled) setPieces(null);
      }
    };
    void load();
    const timer = setInterval(() => {
      if (!watchingOnly.current) void load();
    }, pieceRefreshMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [source?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const thumbnailSource = isDesktop && htmlMedia.ffmpegInstalled === true ? source : undefined;
  const thumbnail = useMemo(
    () => (thumbnailSource ? (seconds: number) => thumbnailUrl(thumbnailSource.infoHash, thumbnailSource.fileIndex, seconds, thumbnailWidth) : null),
    [thumbnailSource?.infoHash, thumbnailSource?.fileIndex], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const saveProgress = useCallback(() => {
    const video = videoRef.current;
    const length = filmLength();
    if (!video || !Number.isFinite(length) || length <= 0 || filmTime() < 1) return;
    useLibrary.getState().setProgress(session.unitKey, {
      position: filmTime(),
      duration: length,
      updatedAt: Date.now(),
      title: session.title,
      season: session.season,
      episode: session.episode,
      episodeName: session.episodeName,
      played: Math.round(Math.min(length, playedSeconds.current)),
    });
  }, [session, filmTime, filmLength]);

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(saveProgress, progressSaveIntervalMs);
    return () => clearInterval(timer);
  }, [playing, saveProgress]);

  useEffect(() => beforeAppClose(saveProgress), [saveProgress]);

  const activitySource = useRef(source);
  activitySource.current = source;
  useEffect(() => {
    const startedAt = Date.now();
    const startPlayed = playedSeconds.current;
    const startSkipped = skippedSeconds.current;
    const startFast = fastSeconds.current;
    const startIntro = introSeconds.current;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      const seconds = Math.round(playedSeconds.current - startPlayed);
      if (seconds < activityMinSeconds) return;
      const saved = useLibrary.getState().progress[session.unitKey];
      recordActivity(
        "play",
        {
          unit: session.unitKey,
          title: titleOf(session.title),
          ...(session.season !== undefined ? { season: session.season, episode: session.episode } : {}),
          startedAt,
          seconds,
          position: saved ? Math.round(saved.position) : undefined,
          duration: saved && saved.duration > 1 ? Math.round(saved.duration) : undefined,
          quality: activitySource.current?.quality,
          skipped: Math.round(skippedSeconds.current - startSkipped) || undefined,
          fast: Math.round(fastSeconds.current - startFast) || undefined,
          intro: Math.round(introSeconds.current - startIntro) || undefined,
          audio: heardTracks.current.audio || undefined,
          subtitles: heardTracks.current.subtitles || undefined,
        },
        startedAt,
      );
    };
    const remove = beforeAppClose(finish);
    return () => {
      remove();
      finish();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const playedTorrent = source?.infoHash;
  useEffect(() => {
    if (!playedTorrent) return;
    void backend.holdOnline(playedTorrent);
    const stopOnExit = beforeAppClose(() => backend.releaseOnline(playedTorrent));
    return () => {
      stopOnExit();
      setTimeout(() => void backend.releaseOnline(playedTorrent).then(() => useTorrents.getState().refresh()), releaseDelayMs);
    };
  }, [playedTorrent]);

  useEffect(() => () => saveProgress(), [saveProgress]);
  useEffect(
    () => () => {
      if (!playerClosed()) return;
      windowFullscreenKept = false;
      void setWindowFullscreen(false, null);
    },
    [],
  );

  const close = useCallback(() => {
    saveProgress();
    closePlayer();
  }, [saveProgress, closePlayer]);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (partyRef.current?.active) {
      partyRef.current.toggle();
      return;
    }
    if (video.paused) void video.play().catch(() => undefined);
    else video.pause();
  }, []);

  const seekTo = useCallback((time: number) => {
    const video = videoRef.current;
    const length = filmLength();
    if (!video || !Number.isFinite(length) || length <= 0) return;
    const target = Math.min(Math.max(0, time), Math.max(0, length - 0.5));
    const jump = target - filmTime();
    if (!segmentSkip.current && jump > countedSeekSeconds) skippedSeconds.current += jump;
    if (segmentSkip.current && jump > 0) introSeconds.current += jump;
    if (conversionRef.current !== null) {
      setConversionStart(target);
      setBuffering(true);
    } else {
      video.currentTime = target;
    }
    setCurrent(target);
    setEnded(false);
    setCountdown(null);
    lastSeekAt.current = Date.now();
    partyRef.current?.seeked(target);
    if (voiceStream.current) {
      clearTimeout(voiceRestart.current);
      voiceRestart.current = setTimeout(() => {
        const stream = voiceStream.current;
        if (stream) void startVoiceNow.current(stream, filmTime());
      }, voiceRestartMs);
    }
    void backend.appLog(`player: seek ${Math.round(target - jump)}s -> ${Math.round(target)}s${segmentSkip.current ? " (skip)" : ""}`);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const skipSegment = useCallback(
    (end: number) => {
      segmentSkip.current = true;
      seekTo(end);
      segmentSkip.current = false;
    },
    [seekTo],
  );

  const showHint = useCallback((text: string) => setHint({ text, id: Date.now() }), []);
  useEffect(() => {
    if (!hint) return;
    const timer = setTimeout(() => setHint(null), hintLifetimeMs);
    return () => clearTimeout(timer);
  }, [hint]);

  const seekRun = useRef({ total: 0, at: 0 });
  const seekBy = useCallback(
    (delta: number) => {
      seekTo(filmTime() + delta);
      const now = performance.now();
      const run = seekRun.current;
      const continues = now - run.at < seekRunGapMs && Math.sign(run.total) === Math.sign(delta);
      run.total = continues ? run.total + delta : delta;
      run.at = now;
      const seconds = Math.abs(run.total);
      const minutes = Math.floor(seconds / 60);
      const amount =
        seconds < 60
          ? t("common.duration.seconds", { seconds })
          : seconds % 60
            ? t("common.duration.minutesSeconds", { minutes, seconds: seconds % 60 })
            : t("common.duration.minutes", { minutes });
      showHint(`${run.total > 0 ? "+" : "−"}${amount}`);
    },
    [seekTo, showHint],
  );

  const switchSource = (next: Source) => {
    if (next.id === source?.id) return;
    resumeAt.current = filmTime();
    setSourceId(next.id);
    setMenu(null);
  };

  const askedSource = useRef(session.preferredSourceId);
  useEffect(() => {
    const wanted = session.preferredSourceId;
    if (!wanted || wanted === askedSource.current) return;
    askedSource.current = wanted;
    const next = sources.find((item) => item.id === wanted);
    if (next) switchSource(next);
  }, [session]); // eslint-disable-line react-hooks/exhaustive-deps

  const liveSourceId = useRef(source?.id);
  liveSourceId.current = source?.id;
  const viewAlive = useRef(true);
  useEffect(() => {
    viewAlive.current = true;
    return () => {
      viewAlive.current = false;
    };
  }, []);

  const credits = segments.find((segment) => segment.kind === "credits" && duration > 0 && segment.start > duration / 2);
  const upNextFrom =
    nextEpisode && duration >= upNextMinDurationSeconds && !credits?.sceneAfter ? (credits?.start ?? duration - upNextTailSeconds) : null;

  const playNext = useCallback(() => {
    if (!nextEpisode || partyRef.current?.blocksNext) return;
    const length = filmLength();
    if (upNextFrom !== null && filmTime() >= upNextFrom && Number.isFinite(length) && length > 0) {
      useLibrary.getState().setProgress(session.unitKey, {
        position: length,
        duration: length,
        updatedAt: Date.now(),
        title: session.title,
        season: session.season,
        episode: session.episode,
        episodeName: session.episodeName,
        played: Math.round(Math.min(length, playedSeconds.current)),
      });
    } else {
      saveProgress();
    }
    play({
      title: session.title,
      unitKey: unitKey("tv", session.title.id, nextEpisode.season, nextEpisode.episode),
      season: nextEpisode.season,
      episode: nextEpisode.episode,
      episodeName: nextEpisode.name,
      preferredSourceId: (useLibrary.getState().sources[unitKey("tv", session.title.id, nextEpisode.season, nextEpisode.episode)] ?? []).find((item) => item.infoHash === source?.infoHash)?.id,
    });
  }, [nextEpisode, play, saveProgress, session, upNextFrom, filmTime, filmLength, source?.infoHash]);

  const [upNextDismissed, setUpNextDismissed] = useState(false);
  const [upNextLeft, setUpNextLeft] = useState<number | null>(null);
  useEffect(() => setUpNextDismissed(false), [session.unitKey]);
  const upNextVisible = upNextFrom !== null && current >= upNextFrom && !upNextDismissed && !ended && countdown === null && !failed && !partyRef.current?.blocksNext;

  useEffect(() => {
    if (!upNextVisible || !goesOn) {
      setUpNextLeft(null);
      return;
    }
    setUpNextLeft((value) => value ?? upNextCountdownSeconds);
  }, [upNextVisible, goesOn]);

  useEffect(() => {
    if (upNextLeft === null || !playing) return;
    if (upNextLeft <= 0) {
      unattendedEpisodes += 1;
      playNext();
      return;
    }
    const timer = setTimeout(() => setUpNextLeft((value) => (value === null ? null : value - 1)), 1000);
    return () => clearTimeout(timer);
  }, [upNextLeft, playing, playNext]);

  const nextSource = useMemo(() => {
    if (!nextEpisode) return undefined;
    const list = sortSources(allSources[unitKey("tv", session.title.id, nextEpisode.season, nextEpisode.episode)] ?? []);
    return list.find((item) => item.infoHash === source?.infoHash) ?? pickInitialSource(list, undefined, settings.preferredQuality);
  }, [nextEpisode, allSources, session.title.id, settings.preferredQuality, source?.infoHash]);

  useEffect(() => {
    if (!nextSource || nextSource.infoHash === source?.infoHash) return;
    const warm = () => warmFile(nextSource.infoHash, nextSource.fileIndex, false);
    warm();
    const timer = setInterval(warm, nextWarmEveryMs);
    return () => clearInterval(timer);
  }, [nextSource?.id, source?.infoHash]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!upNextVisible || !nextSource || buffering) return;
    const abort = new AbortController();
    const ranges = [`bytes=0-${upNextPreloadBytes - 1}`, ...(indexAtEnd.test(nextSource.fileName) ? [`bytes=-${upNextTailBytes}`] : [])];
    void (async () => {
      try {
        const url = await streamUrl(nextSource.infoHash, nextSource.fileIndex);
        for (const range of ranges) {
          const response = await fetch(url, { headers: { Range: range }, signal: abort.signal });
          const reader = response.body?.getReader();
          if (!reader) continue;
          while (!(await reader.read()).done) {
            if (abort.signal.aborted) return;
          }
        }
      } catch {
        return;
      }
    })();
    return () => abort.abort();
  }, [upNextVisible, nextSource?.id, buffering]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickTarget = useMemo<PickTarget | null>(() => {
    const details = titleDetails.data;
    if (!details || !settings.autoPick) return null;
    return {
      title: session.title,
      originalTitle: details.originalTitle,
      originalLanguage: details.language,
      seasons: details.seasons,
      season: session.season,
      episode: session.episode,
      layout: playerLayout.data ?? null,
      runtimeMinutes: details.runtimeMinutes,
      anime: details.isAnime,
    };
  }, [titleDetails.data, settings.autoPick, session, playerLayout.data]);
  const pickEntry = useAutoPick((state) => state.entries[session.unitKey]);
  const [releaseBusy, setReleaseBusy] = useState<string | null>(null);
  const releaseOf = (item: Source | undefined): PickCandidate | undefined => {
    const candidates = pickEntry?.candidates ?? [];
    if (!item) return undefined;
    const known = candidates.find((candidate) => pickEntry?.hashes[candidate.id] === item.infoHash);
    if (known) return known;
    const total = useTorrents.getState().byHash[item.infoHash]?.totalBytes ?? 0;
    if (!(total > 0)) return undefined;
    return candidates.find((candidate) => candidate.sizeBytes > 0 && Math.abs(candidate.sizeBytes - total) / total < sameSizeShare);
  };
  const seedsOf = (item: Source): number | null => {
    const known = releaseOf(item);
    if (known) return known.seeds;
    const total = useTorrents.getState().byHash[item.infoHash]?.totalBytes ?? 0;
    if (!(total > 0)) return null;
    return (pickEntry?.seen ?? []).find((entry) => entry.sizeBytes > 0 && Math.abs(entry.sizeBytes - total) / total < sameSizeShare)?.seeds ?? null;
  };
  const currentRelease = releaseOf(source);
  const otherReleases = (pickEntry?.candidates ?? []).filter(
    (candidate) => candidate.id !== currentRelease?.id && pickEntry?.hashes[candidate.id] !== source?.infoHash,
  );
  const voiceSources = [
    ...otherReleases,
    ...(pickEntry?.donors ?? []).filter((donor) => !otherReleases.some((candidate) => candidate.id === donor.id) && donor.id !== currentRelease?.id),
  ];

  useEffect(() => {
    if (pickTarget && (menu === "quality" || menu === "audio" || slowSource)) void requestPick(pickTarget);
  }, [menu, slowSource, pickTarget]);

  const switchRelease = async (candidate: PickCandidate) => {
    if (releaseBusy) return;
    setMenu(null);
    if (candidate.health === "poor") toast(t("player.release.poorWarning"), "info");
    setReleaseBusy(candidate.id);
    try {
      choosePick(session.unitKey, candidate.id, false);
      const infoHash = await commitPick(session.unitKey);
      const next = infoHash ? (useLibrary.getState().sources[session.unitKey] ?? []).find((item) => item.infoHash === infoHash) : undefined;
      if (!next) {
        toast(t("stage.pick.noFile"), "error");
        return;
      }
      switchSource(next);
      showHint(t("player.release.switched"));
    } catch (error) {
      toast(describeError(error), "error");
    } finally {
      setReleaseBusy(null);
    }
  };

  const [externalAudio, setExternalAudio] = useState<{ key: string; url: string } | null>(null);
  const outside = useRef<Record<string, { key: string; delay: number; guess: TrackGuess; release: boolean }>>({});
  const [audioBusy, setAudioBusy] = useState<string | null>(null);
  const delayBeforeBorrow = useRef(0);
  const audioFiles = useMemo(
    () => (usingMpv && source && torrent ? torrentAudioFiles(torrent.files, source.fileName, session.episode) : []),
    [usingMpv, source?.id, torrent?.files.length, session.episode], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const videoPath = torrent?.files.find((file) => file.index === source?.fileIndex)?.path ?? source?.fileName ?? "";
  const fileGuess = useMemo<TrackGuess>(() => {
    const voices = (currentRelease?.voiceTracks ?? []).filter((voice) => voice.kind !== "original");
    const languages = [...new Set(voices.map((voice) => voice.language).filter(Boolean))];
    if (languages.length !== 1) return {};
    return voices.length === 1 ? { code: languages[0], kind: voices[0].kind, author: voices[0].author } : { code: languages[0] };
  }, [currentRelease]);
  const shownAudio = media.tracks?.audio ?? [];
  const audioGuess = (track: AudioTrackInfo): TrackGuess => {
    if (track.externalFile) {
      const known = outside.current[track.externalFile];
      return { ...known?.guess, origin: t(known?.release ? "player.track.otherRelease" : "player.track.separateFile") };
    }
    const stated = currentRelease?.voiceTracks ?? [];
    if (shownAudio.filter((other) => !other.externalFile).length !== 1) return {};
    if (stated.length === 1) return { code: stated[0].language, kind: stated[0].kind, author: stated[0].author };
    return audioFiles.length > 0 && originalLanguage ? { code: originalLanguage, kind: "original" } : {};
  };
  const looseAudioFiles = audioFiles.filter(
    (option) => !shownAudio.some((track) => track.externalFile?.endsWith(`/stream/${source?.infoHash}/${option.file.index}`)),
  );

  const attachAudio = async (infoHash: string, fileIndex: number, key: string, guess: TrackGuess, release: boolean, sync: boolean) => {
    if (!usingMpv || !source || audioBusy) return;
    const startedFor = source.id;
    const sameSource = () => viewAlive.current && liveSourceId.current === startedFor;
    setAudioBusy(key);
    setMenu(null);
    try {
      const url = await streamUrl(infoHash, fileIndex);
      let offset: number | null = null;
      let stretch = 1;
      if (sync) {
        showHint(t("player.voice.syncing"));
        const reference = { infoHash: source.infoHash, fileIndex: source.fileIndex };
        const other = { infoHash, fileIndex };
        try {
          await Promise.all([backend.audioPrint(reference, "head", syncPrintSeconds), backend.audioPrint(other, "head", syncPrintSeconds)]);
          const found = await backend.audioOffset(reference, other);
          if (found && found.matchedSeconds >= syncLeastSeconds) offset = found.seconds;
          for (const factor of offset === null ? voiceStretches : []) {
            if (!sameSource()) return;
            const slowed = { ...other, stretch: factor };
            await backend.audioPrint(slowed, "head", syncPrintSeconds);
            const matched = await backend.audioOffset(reference, slowed);
            if (matched && matched.matchedSeconds >= syncLeastSeconds) {
              offset = matched.seconds;
              stretch = factor;
              break;
            }
          }
        } catch {
          offset = null;
        }
      }
      if (!sameSource()) return;
      if (!sync) showHint(t("player.voice.attaching"));
      const heard = () => mpvPlayer.video.tracks()?.audio ?? [];
      const before = new Set(heard().map((track) => track.externalFile));
      const added = () => heard().filter((track) => track.externalFile && (track.externalFile === url || !before.has(track.externalFile)));
      const startedAt = Date.now();
      if (added().length === 0) await mpv.command("audio-add", url, "auto").catch(() => undefined);
      while (sameSource() && added().length === 0 && Date.now() - startedAt < audioAttachWaitMs) await new Promise((resolve) => setTimeout(resolve, 300));
      if (!sameSource()) return;
      const found = added();
      if (found.length === 0) {
        void backend.appLog(`player: outside sound ${key} did not open in ${Math.round((Date.now() - startedAt) / 1000)}s`);
        toast(t("player.voice.failed"), "error");
        return;
      }
      const wanted = guess.code || settings.audioLanguage || language;
      const fits = (track: AudioTrackInfo) => {
        const info = soundInfo(track, locale, originalLanguage || undefined);
        const voiced = guess.author ? sameVoice({ code: info.code, kind: null, author: info.author }, { code: info.code, kind: null, author: guess.author }) : false;
        return (guess.code && info.code === guess.code ? 2 : 0) + (voiced ? 4 : 0) + (guess.kind && info.kind === guess.kind ? 1 : 0);
      };
      const fitting = [...found].sort((a, b) => fits(b) - fits(a))[0];
      const chosen =
        fits(fitting) > 0
          ? fitting
          : (found.find((track) => languageCode(track.language) === wanted) ?? found.find((track) => languageCode(track.language) !== originalLanguage) ?? found[0]);
      if (externalAudio) {
        const left = outside.current[externalAudio.url];
        if (left) left.delay = audioDelay;
      } else {
        delayBeforeBorrow.current = audioDelay;
      }
      if (stretch !== 1 && offset !== null && htmlMedia.ffmpegInstalled === true) {
        const ordered = [...found].sort((a, b) => a.index - b.index);
        const stream: VoiceStream = { infoHash, fileIndex, track: Math.max(0, ordered.indexOf(chosen)), stretch, shift: offset, key, guess, release, url };
        for (const track of found) {
          const raw = mpvPlayer.video.audioId(track.index);
          if (raw !== null) await mpv.command("audio-remove", raw).catch(() => undefined);
        }
        voiceStream.current = stream;
        pickedAudio.current = true;
        setFilterStretch(1);
        setAudioDelay(0);
        await startVoice(stream, filmTime());
        showHint(t("player.voice.synced"));
        void backend.appLog(
          `player: outside sound ${key} from ${infoHash.slice(0, 8)} file ${fileIndex} track ${stream.track}, speed ${stretch.toFixed(5)}, offset=${offset.toFixed(2)}, corrected stream`,
        );
        return;
      }
      const address = chosen.externalFile ?? url;
      const id = mpvPlayer.video.audioId(chosen.index);
      if (id !== null) await mpv.set("aid", id).catch(() => undefined);
      setAudioTrack(chosen.index);
      voiceStream.current = null;
      setVoiceAt(0);
      setFilterStretch(stretch);
      const delay = sync && offset !== null ? Math.round(-offset * 100) / 100 : 0;
      outside.current[address] = { key, delay, guess, release };
      setExternalAudio({ key, url: address });
      pickedAudio.current = true;
      setAudioDelay(delay);
      if (sync && offset !== null) showHint(t("player.voice.synced"));
      else if (sync) toast(t("player.voice.noSync"), "info");
      else showHint(audioFace(chosen, locale, originalLanguage || undefined, guess).name);
      void backend.appLog(
        `player: outside sound ${key} from ${infoHash.slice(0, 8)} file ${fileIndex}, tracks=${found.length}, offset=${offset === null ? "none" : offset.toFixed(2)}${stretch !== 1 ? `, speed ${stretch.toFixed(5)} by the mpv filter` : ""}`,
      );
    } catch (error) {
      if (sameSource()) toast(describeError(error), "error");
    } finally {
      if (viewAlive.current) setAudioBusy(null);
    }
  };

  const borrowVoice = async (candidate: PickCandidate, voice: ReleaseVoice, key: string) => {
    if (!usingMpv || audioBusy || !source) return;
    const startedFor = source.id;
    const sameSource = () => viewAlive.current && liveSourceId.current === startedFor;
    setAudioBusy(key);
    try {
      const ready = await inspectPick(session.unitKey, candidate.id);
      if (!sameSource()) return;
      const video = ready?.preview.files.find((file) => file.index === ready.fileIndex);
      if (!ready || !video) {
        toast(t("stage.pick.noFile"), "error");
        return;
      }
      const separate = torrentAudioFiles(ready.preview.files, baseName(video.path), session.episode);
      const named = voice.author.toLowerCase();
      const chosen = named ? separate.find((option) => option.label.toLowerCase().includes(named)) : separate[0];
      await backend.addTorrent(ready.infoHash, [], useSettings.getState().downloadDir || null);
      if (!sameSource()) return;
      setAudioBusy(null);
      await attachAudio(ready.infoHash, chosen?.file.index ?? ready.fileIndex, key, { code: voice.language, kind: voice.kind, author: voice.author }, true, true);
    } catch (error) {
      toast(describeError(error), "error");
    } finally {
      setAudioBusy(null);
    }
  };

  const soundRows = (): SoundRow[] => {
    const rows: SoundRow[] = [];
    for (const track of shownAudio) {
      const guess = audioGuess(track);
      const info = soundInfo(track, locale, originalLanguage || undefined, guess);
      const row: SoundRow = {
        key: `track:${track.index}`,
        voice: info,
        name: info.name,
        codec: info.codec,
        codecFull: info.codecFull,
        layout: info.layout,
        lossless: info.lossless,
        origin: guess.origin ?? "",
        ready: true,
        on: track.index === audioTrack,
        busy: false,
        title: track.title,
        pick: () => chooseAudioTrack(track),
      };
      const twin =
        info.author || info.kind === "original"
          ? rows.findIndex((other) => sameVoice(other.voice, info) && other.codec === info.codec && other.layout === info.layout)
          : -1;
      if (twin < 0) rows.push(row);
      else if (row.on) rows[twin] = row;
    }
    if (!usingMpv || !source) return rows;
    for (const option of looseAudioFiles) {
      const known = audioFileGuess(option.file.path, videoPath, fileGuess);
      const voice: VoiceLike = { code: known.code ?? "", kind: known.kind ?? null, author: known.author ?? "" };
      if (voice.author && rows.some((other) => sameVoice(other.voice, voice))) continue;
      const key = `file:${option.file.index}`;
      rows.push({
        key,
        voice,
        name: audioFileFace(option.file.path, videoPath, locale, fileGuess).name,
        codec: "",
        codecFull: "",
        layout: "",
        lossless: false,
        origin: t("player.track.separateFile"),
        ready: false,
        on: false,
        busy: audioBusy === key,
        title: option.file.path,
        pick: () => void attachAudio(source.infoHash, option.file.index, key, known, false, false),
      });
    }
    if (!pickTarget) return rows;
    for (const candidate of voiceSources) {
      (candidate.voiceTracks ?? []).forEach((item, index) => {
        if (item.kind === "original") return;
        const voice: VoiceLike = { code: item.language, kind: item.kind, author: item.author };
        if (rows.some((other) => sameVoice(other.voice, voice))) return;
        if (!voice.author && rows.some((other) => other.voice.code === voice.code && (!other.voice.kind || other.voice.kind === voice.kind))) return;
        const key = `borrow:${candidate.id}:${index}`;
        rows.push({
          key,
          voice,
          name: voiceFace(item, locale).name,
          codec: "",
          codecFull: "",
          layout: "",
          lossless: false,
          origin: t("player.track.otherRelease"),
          ready: false,
          on: false,
          busy: audioBusy === key,
          health: candidate.health,
          title: candidate.title,
          pick: () => void borrowVoice(candidate, item, key),
        });
      });
    }
    return rows;
  };

  useEffect(() => {
    outside.current = {};
    voiceStream.current = null;
    clearTimeout(voiceRestart.current);
    setVoiceAt(0);
    setFilterStretch(1);
    if (!externalAudio) return;
    setExternalAudio(null);
    setAudioDelay(delayBeforeBorrow.current);
  }, [source?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const voicedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!usingMpv || !source?.donorId || !pickTarget || !metadataReady || externalAudio || audioBusy) return;
    if (voicedFor.current === source.id) return;
    const tracks = media.tracks?.audio;
    if (!tracks || tracks.length === 0) return;
    const wish = audioWish(preferences, originalLanguage);
    const wanted = wish?.language ?? "";
    voicedFor.current = source.id;
    if (!wanted || wanted === originalLanguage) return;
    if (tracks.some((track) => languageCode(track.language) === wanted)) return;
    const donorId = source.donorId;
    const startedFor = source.id;
    void (async () => {
      await requestPick(pickTarget).catch(() => undefined);
      const entry = useAutoPick.getState().entries[session.unitKey];
      const known = [...(entry?.donors ?? []), ...(entry?.candidates ?? [])];
      const donor = known.find((candidate) => candidate.id === donorId) ?? entry?.donors?.[0];
      if (!donor || liveSourceId.current !== startedFor) {
        void backend.appLog(`player: no voice donor found for ${source.pickId ?? source.infoHash.slice(0, 8)}`);
        return;
      }
      const remembered = (preferences?.audioAuthor || preferences?.releaseVoice || wish?.author || "").toLowerCase();
      const order: (string | null)[] = ["dub", "mvo", "dvo", "avo", "vo", null];
      const voices = (donor.voiceTracks ?? []).filter((voice) => voice.language === wanted && voice.kind !== "original");
      const voice =
        voices.find((item) => remembered && item.author.toLowerCase().includes(remembered)) ??
        [...voices].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))[0];
      if (!voice) return;
      void backend.appLog(`player: borrowing the ${wanted} voice "${voice.author || voice.kind || "-"}" from ${donor.id} for ${source.pickId ?? "-"}`);
      await borrowVoice(donor, voice, `borrow:${donor.id}:auto`);
    })();
  }, [usingMpv, source?.id, metadataReady, media.tracks, pickTarget, externalAudio, audioBusy]); // eslint-disable-line react-hooks/exhaustive-deps

  const nextPicked = useRef<string | null>(null);
  useEffect(() => {
    if (!settings.autoPick || !settings.autoNextEpisode || !nextCandidate || nextEpisode || !titleDetails.data) return;
    if (!(duration > 0) || duration - current > nextPickAheadSeconds) return;
    const key = unitKey("tv", session.title.id, nextCandidate.season, nextCandidate.episode);
    if (nextPicked.current === key) return;
    nextPicked.current = key;
    const details = titleDetails.data;
    void autoPlay({
      title: session.title,
      originalTitle: details.originalTitle,
      originalLanguage: details.language,
      seasons: details.seasons,
      season: nextCandidate.season,
      episode: nextCandidate.episode,
      layout: playerLayout.data ?? null,
      anime: details.isAnime,
    }).catch(() => null);
  }, [current, duration, nextCandidate, nextEpisode, settings.autoPick, settings.autoNextEpisode, titleDetails.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleFullscreen = useCallback(() => {
    setFullscreen((value) => {
      void setWindowFullscreen(!value, rootRef.current);
      if (onPage) usePlayerPlacement.getState().setExpanded(!value);
      return !value;
    });
  }, [onPage]);

  const toggleTheater = useCallback(() => {
    if (!onPage || fullscreen) return;
    const { expanded, setExpanded } = usePlayerPlacement.getState();
    setExpanded(!expanded);
  }, [onPage, fullscreen]);

  const [mini, setMini] = useState(() => miniWindowKept && !playerClosed());
  useEffect(() => {
    miniWindowKept = mini;
  }, [mini]);
  const pictureShape = useRef<[number, number]>([16, 9]);
  const toggleMini = useCallback(() => {
    // On Android the system draws the small window and says when it opens and closes (MainActivity.kt).
    if (isAndroid) {
      void setMiniWindow(true, ...pictureShape.current).catch(() => undefined);
      return;
    }
    if (onPage) usePlayerPlacement.getState().setExpanded(!mini);
    if (!mini) {
      setFullscreen(false);
      void setWindowFullscreen(false, rootRef.current).then(() => setMiniWindow(true));
    } else {
      void setMiniWindow(false);
    }
    setMini(!mini);
  }, [mini, onPage]);
  useEffect(
    () => () => {
      if (!playerClosed()) return;
      miniWindowKept = false;
      void setMiniWindow(false);
    },
    [],
  );


  useEffect(() => {
    const video = videoRef.current;
    if (video && usingMpv) {
      video.volume = volume;
      video.muted = muted;
    }
    const timer = setTimeout(() => useSettings.getState().patch({ volume, muted }), settingsSaveDelayMs);
    return () => clearTimeout(timer);
  }, [volume, muted, url, heardConverted, usingMpv]);

  useAudioEffects(videoRef, !usingMpv && mpvChoice.mode === "unavailable", url, settings.audioMode, volume, muted || heardConverted !== null);

  const changeVolume = useCallback(
    (delta: number) => {
      setMuted(false);
      setVolume((value) => {
        const next = Math.min(volumeMax, Math.max(0, Math.round((value + delta) * 100) / 100));
        showHint(t("player.hint.volume", { percent: Math.round(next * 100) }));
        return next;
      });
    },
    [showHint],
  );


  const hideTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const wakeControls = useCallback(() => {
    setControlsVisible(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setControlsVisible(false), controlsHideDelayMs);
  }, []);

  useEffect(() => {
    wakeControls();
    return () => clearTimeout(hideTimer.current);
  }, [wakeControls]);

  const [askStill, setAskStill] = useState(() => useSettings.getState().stillWatching && unattendedEpisodes >= stillWatchingAfter);
  const attended = useCallback(() => {
    unattendedEpisodes = 0;
  }, []);
  useEffect(() => {
    if (askStill && metadataReady && !partyRef.current?.active) videoRef.current?.pause();
    else if (askStill && partyRef.current?.active) setAskStill(false);
  }, [askStill, metadataReady]);
  const stillHere = () => {
    unattendedEpisodes = 0;
    setAskStill(false);
    void videoRef.current?.play().catch(() => undefined);
  };

  const holdSpeed = useRef<{ timer: ReturnType<typeof setTimeout> | undefined; active: boolean; rate: number }>({ timer: undefined, active: false, rate: 1 });
  useEffect(() => {
    const release = (event: KeyboardEvent) => {
      if (event.key !== " " && event.code !== "Space") return;
      const hold = holdSpeed.current;
      if (hold.timer === undefined && !hold.active) return;
      clearTimeout(hold.timer);
      hold.timer = undefined;
      if (hold.active) {
        hold.active = false;
        if (videoRef.current) videoRef.current.playbackRate = hold.rate;
        showHint(t("player.hint.speed", { rate: hold.rate }));
      } else {
        togglePlay();
      }
    };
    const letGo = () => {
      const hold = holdSpeed.current;
      clearTimeout(hold.timer);
      hold.timer = undefined;
      if (!hold.active) return;
      hold.active = false;
      if (videoRef.current) videoRef.current.playbackRate = hold.rate;
    };
    window.addEventListener("keyup", release);
    window.addEventListener("blur", letGo);
    document.addEventListener("visibilitychange", letGo);
    return () => {
      window.removeEventListener("keyup", release);
      window.removeEventListener("blur", letGo);
      document.removeEventListener("visibilitychange", letGo);
      letGo();
    };
  }, [togglePlay, showHint]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || placement !== "full") return;
    const onWheel = (event: WheelEvent) => {
      if ((event.target as HTMLElement).closest(".player__menu, .player__panel, .player__episodes, .player__stats-panel")) return;
      event.preventDefault();
      changeVolume(event.deltaY < 0 ? wheelVolumeStep : -wheelVolumeStep);
      wakeControls();
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    return () => root.removeEventListener("wheel", onWheel);
  }, [placement, changeVolume, wakeControls]);

  const menuClosedAt = useRef(0);
  useEffect(() => {
    if (menu === null) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.button !== 0) return;
      if ((event.target as HTMLElement | null)?.closest(".player__menu, [data-menu-toggle]")) return;
      menuClosedAt.current = performance.now();
      setMenu(null);
    };
    document.addEventListener("pointerdown", closeOutside, true);
    return () => document.removeEventListener("pointerdown", closeOutside, true);
  }, [menu]);
  const clickPicture = () => {
    if (touchControls.echoes()) return;
    if (performance.now() - menuClosedAt.current < menuCloseClickMs) return;
    if (placement === "docked") onReturn();
    else togglePlay();
  };

  useEffect(() => {
    const [width, height] = resolution.split("×").map(Number);
    if (width > 0 && height > 0) pictureShape.current = [width, height];
  }, [resolution]);
  useEffect(() => {
    if (!isAndroid) return;
    const onMini = (event: Event) => {
      setMenu(null);
      setMini((event as CustomEvent<boolean>).detail);
    };
    window.addEventListener("kinuza-mini", onMini);
    return () => window.removeEventListener("kinuza-mini", onMini);
  }, []);
  useEffect(() => {
    if (!isAndroid || placement !== "full") return;
    void backend.deviceFullscreen(true).catch(() => undefined);
    return () => void backend.deviceFullscreen(false).catch(() => undefined);
  }, [placement]);

  const levelGauge = useRef<LevelGaugeHandle>(null);
  const scrubReadout = useRef<ScrubReadoutHandle>(null);
  const holdSeekBar = (held: boolean) => {
    wakeControls();
    if (held) clearTimeout(hideTimer.current);
  };
  const touchControls = useTouchControls({
    toggleControls: () => {
      attended();
      if (placement === "docked") onReturn();
      else if (menu !== null) setMenu(null);
      else if (controlsVisible) {
        clearTimeout(hideTimer.current);
        setControlsVisible(false);
      } else wakeControls();
    },
    togglePlay,
    seekBy: (direction) => seekBy(direction * seekStepSeconds),
    holdSpeed: (on) => {
      const hold = holdSpeed.current;
      const video = videoRef.current;
      if (!on) {
        if (hold.active && video) video.playbackRate = hold.rate;
        hold.active = false;
        return false;
      }
      if (!video || video.paused || partyRef.current?.active) return false;
      hold.active = true;
      hold.rate = video.playbackRate;
      video.playbackRate = holdSpeedRate;
      showHint(t("player.hint.speed", { rate: holdSpeedRate }));
      return true;
    },
    scrubFrom: () => (Number.isFinite(filmLength()) && filmLength() > 0 ? { time: filmTime(), duration: filmLength() } : null),
    scrub: (time, from) => scrubReadout.current?.show({ time, from }),
    scrubEnd: (time) => {
      scrubReadout.current?.show(null);
      if (time !== null) seekTo(time);
    },
    levelFrom: (kind) => {
      setHint(null);
      levelGauge.current?.start(kind);
    },
    level: (change) => levelGauge.current?.move(change),
    levelEnd: () => levelGauge.current?.end(),
    fill: (on) => {
      const [width, height] = resolution.split("×").map(Number);
      const area = rootRef.current?.getBoundingClientRect();
      if (!area || !(width > 0) || !(height > 0)) return;
      const picture = width / height;
      const screen = area.width / area.height;
      const next = on ? Math.min(zoomMax, Math.max(picture / screen, screen / picture)) : 1;
      setZoom(next);
      showHint(t(on ? "player.hint.fill" : "player.hint.fit"));
    },
  });

  const controlsShown = controlsVisible || !playing || menu !== null || failed;
  // mpv does not know of the controls, so its subtitles would stand on the seek bar.
  useEffect(() => {
    if (!usingMpv) return;
    const root = rootRef.current;
    const bar = root?.querySelector<HTMLElement>(".player__bottom");
    const covered = placement === "full" && !mini && controlsShown && root && bar ? ((bar.offsetHeight - controlsShadePx) / root.clientHeight) * 100 - subtitleMarginPercent : 0;
    void mpv.set("sub-pos", Math.round(100 - Math.max(settings.subtitlePosition, covered, 0))).catch(() => undefined);
  }, [usingMpv, controlsShown, placement, mini, settings.subtitlePosition, generation]);
  const onlyWatching = mini || (!controlsShown && !buffering && !statsShown && !onlinePanel && !editorShown && aligner === null);
  watchingOnly.current = onlyWatching;
  useEffect(() => {
    if (usingMpv) void mpv.quiet(onlyWatching).catch(() => undefined);
    calmTorrentPolling(onlyWatching);
    if (!onlyWatching) setCurrent(filmTime());
    return () => {
      void (usingMpv && mpv.quiet(false).catch(() => undefined));
      calmTorrentPolling(false);
    };
  }, [onlyWatching, usingMpv, filmTime]);
  const skipKey = skippable ? `${skippable.kind}:${skippable.start}` : null;
  const [skipFresh, setSkipFresh] = useState(false);

  useEffect(() => {
    if (!skipKey) return;
    setSkipFresh(true);
    const timer = setTimeout(() => setSkipFresh(false), skipOfferShownMs);
    return () => clearTimeout(timer);
  }, [skipKey]);

  const skipShown = skipFresh || controlsShown;

  const changeZoom = (delta: number) =>
    setZoom((value) => {
      const next = Math.round(Math.min(zoomMax, Math.max(zoomMin, value + delta)) * 10) / 10;
      showHint(t("player.picture.zoomHint", { percent: Math.round(next * 100) }));
      return next;
    });

  const cycleAspect = () =>
    setAspect((value) => {
      const next = aspectChoices[(aspectChoices.indexOf(value) + 1) % aspectChoices.length];
      showHint(next === "auto" ? t("player.picture.aspectAuto") : t("player.picture.aspectHint", { aspect: next }));
      return next;
    });

  const resetPicture = () => {
    setZoom(1);
    setAspect("auto");
    if (rate !== 1) {
      if (videoRef.current) videoRef.current.playbackRate = 1;
      setRate(1);
      rememberForTitle(session.title, { rate: 1 });
    }
    showHint(t("player.picture.resetDone"));
  };

  const jumpChapter = (direction: 1 | -1) => {
    if (chapters.length === 0) return;
    const now = filmTime();
    let target: Chapter | undefined;
    if (direction > 0) {
      target = chapters.find((chapter) => chapter.start > now + 0.5);
    } else {
      const index = chapters.findIndex((chapter) => now >= chapter.start && now < chapter.end);
      const here = chapters[index];
      target = here && now - here.start > chapterRestartSeconds ? here : chapters[Math.max(0, index - 1)];
    }
    if (!target) return;
    seekTo(target.start);
    showHint(target.title || t("player.chapter", { number: chapters.indexOf(target) + 1 }));
  };

  const shotLabel = () => {
    const episode =
      session.episode !== undefined
        ? `S${String(session.season ?? 0).padStart(2, "0")}E${String(session.episode).padStart(2, "0")}`
        : session.title.year;
    return [session.title.title, episode, formatClock(filmTime()).replace(/:/g, "-")].filter(Boolean).join(" ");
  };

  const takeScreenshot = async () => {
    if (!isDesktop) return;
    try {
      let path: string;
      if (usingMpv) {
        path = await mpv.screenshot(shotLabel());
      } else {
        const video = videoRef.current;
        if (!video || !video.videoWidth) return;
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext("2d")?.drawImage(video, 0, 0);
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
        if (!blob) throw new Error("screenshot_invalid");
        path = await backend.saveScreenshot(new Uint8Array(await blob.arrayBuffer()), shotLabel());
      }
      toast(t("player.screenshot.saved"), "success", isAndroid ? undefined : {
        label: t("player.screenshot.show"),
        run: () => void import("@tauri-apps/plugin-opener").then(({ revealItemInDir }) => revealItemInDir(path)),
      });
    } catch (error) {
      toast(describeError(error), "error");
    }
  };

  const extraKeys = useRef<Record<string, () => void>>({});
  extraKeys.current = {
    "=": () => changeZoom(zoomStep),
    "+": () => changeZoom(zoomStep),
    "-": () => changeZoom(-zoomStep),
    v: cycleAspect,
    r: resetPicture,
    p: () => void takeScreenshot(),
    d: () => setStatsShown((value) => !value),
    PageDown: () => jumpChapter(1),
    PageUp: () => jumpChapter(-1),
    MediaPlayPause: togglePlay,
    ...(partyRef.current?.active
      ? {
          ...Object.fromEntries(partyReactions.map((reaction, index) => [String(index + 1), () => sendReaction(reaction)])),
          Enter: () => useParty.getState().setPanel(true, "chat"),
        }
      : {}),
    MediaTrackNext: playNext,
    MediaStop: () => videoRef.current?.pause(),
  };


  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || event.target instanceof HTMLTextAreaElement) return;
      if (placement !== "full" && !hovered.current && !event.key.startsWith("Media")) return;
      if (document.querySelector(".backdrop")) return;
      attended();
      if (askStill) {
        event.preventDefault();
        stillHere();
        return;
      }
      if (event.key === " ") {
        event.preventDefault();
        if (event.repeat) return;
        const hold = holdSpeed.current;
        clearTimeout(hold.timer);
        hold.timer = setTimeout(() => {
          hold.timer = undefined;
          const element = videoRef.current;
          if (!element || element.paused || partyRef.current?.active) return;
          hold.active = true;
          hold.rate = element.playbackRate;
          element.playbackRate = holdSpeedRate;
          showHint(t("player.hint.holdSpeed", { rate: holdSpeedRate }));
        }, holdSpeedAfterMs);
        wakeControls();
        return;
      }
      const video = videoRef.current;
      const stepRate = (direction: 1 | -1) => {
        const index = playbackRates.indexOf(rate) + direction;
        const next = playbackRates[Math.min(playbackRates.length - 1, Math.max(0, index))];
        if (partyRef.current?.setRate(next)) {
          showHint(t("player.hint.speed", { rate: next }));
          return;
        }
        if (video) video.playbackRate = next;
        setRate(next);
        rememberForTitle(session.title, { rate: next });
        showHint(t("player.hint.speed", { rate: next }));
      };
      const handlers: Record<string, () => void> = {
        k: togglePlay,
        ArrowLeft: () => seekBy(event.shiftKey ? -longSeekStepSeconds : -seekStepSeconds),
        ArrowRight: () => seekBy(event.shiftKey ? longSeekStepSeconds : seekStepSeconds),
        j: () => seekBy(-seekStepSeconds),
        l: () => seekBy(seekStepSeconds),
        ArrowUp: () => changeVolume(volumeStep),
        ArrowDown: () => changeVolume(-volumeStep),
        Home: () => seekTo(0),
        End: () => seekTo(filmLength()),
        f: toggleFullscreen,
        t: toggleTheater,
        i: toggleMini,
        m: () => setMuted((value) => !value),
        n: playNext,
        b: () => {
          if (previousEpisode) playEpisode(previousEpisode);
        },
        e: () => {
          if (session.episode !== undefined) setEpisodesShown((value) => !value);
        },
        c: () => setMenu((value) => (value === "subtitles" ? null : "subtitles")),
        a: () => setMenu((value) => (value === "audio" ? null : "audio")),
        "[": () => stepRate(-1),
        "]": () => stepRate(1),
        g: () => shiftSubtitles(-delayStepSeconds),
        h: () => shiftSubtitles(delayStepSeconds),
        x: () => secondary && useSettings.getState().patch({ dualSubtitles: swapped(dualLayoutOf(useSettings.getState().dualSubtitles)) }),
        s: () => {
          if (skippable) skipSegment(skippable.end);
        },
        "?": () => setHotkeysShown((value) => !value),
        Escape: () => {
          if (episodesShown) setEpisodesShown(false);
          else if (hotkeysShown) setHotkeysShown(false);
          else if (statsShown) setStatsShown(false);
          else if (editorShown) setEditorShown(false);
          else if (aligner) setAligner(null);
          else if (onlinePanel) setOnlinePanel(false);
          else if (menu) setMenu(null);
          else if (fullscreen && !isAndroid) toggleFullscreen();
          else if (placement !== "full") return;
          else if (onPage) usePlayerPlacement.getState().setExpanded(false);
          else close();
        },
      };
      if (/^[0-9]$/.test(event.key) && video && Number.isFinite(filmLength())) {
        event.preventDefault();
        seekTo((filmLength() * Number(event.key)) / 10);
        showHint(`${Number(event.key) * 10}%`);
        wakeControls();
        return;
      }
      const sameKeys: Record<string, string> = { "и": "b", "у": "e", "а": "f", "ь": "m", "л": "k", "о": "j", "д": "l", "т": "n", "с": "c", "ф": "a", "х": "[", "ъ": "]", "п": "g", "р": "h", "ы": "s", "ш": "i", "е": "t", "м": "v", "к": "r", "з": "p", "в": "d" };
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      const asksForHelp = event.shiftKey && event.code === "Slash";
      const extra = extraKeys.current;
      const handler = asksForHelp
        ? handlers["?"]
        : (handlers[event.key] ?? handlers[key] ?? handlers[sameKeys[key] ?? ""] ?? extra[event.key] ?? extra[key] ?? extra[sameKeys[key] ?? ""]);
      if (!handler) return;
      event.preventDefault();
      handler();
      wakeControls();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePlay, seekBy, seekTo, changeVolume, toggleFullscreen, toggleTheater, playNext, close, menu, fullscreen, wakeControls, rate, showHint, subtitleDelay, skippable, toggleMini, onlinePanel, aligner, editorShown, secondary, hotkeysShown, statsShown, previousEpisode, episodesShown, placement, onPage, askStill, attended]);


  const subtitleText = useCueText(cues, subtitleDelay, filmTime, rate);
  const secondaryText = useCueText(secondaryCues, secondDelay, filmTime, rate);

  const bufferingNow = useRef(buffering);
  bufferingNow.current = buffering;
  const embeddedCues = useEmbeddedSubtitles(
    () => ({ time: filmTime(), duration: filmLength(), busy: bufferingNow.current }),
    source ?? null,
    usingMpv ? null : embeddedSubtitle,
  );
  const secondaryEmbeddedCues = useEmbeddedSubtitles(
    () => ({ time: filmTime(), duration: filmLength(), busy: bufferingNow.current }),
    source ?? null,
    usingMpv ? null : secondaryEmbedded,
  );

  useEffect(() => {
    if (secondaryEmbedded !== null) setSecondaryCues(secondaryEmbeddedCues);
  }, [secondaryEmbeddedCues, secondaryEmbedded]);

  useEffect(() => {
    if (!usingMpv || generation === 0 || !secondary) return;
    if (secondOutside.current) {
      outsideTracks.current.second = null;
      void showOutside(secondOutside.current, "second").catch(() => undefined);
      return;
    }
    if (!secondary.key.startsWith("embedded:")) return;
    const index = Number(secondary.key.slice("embedded:".length));
    void mpv.set("secondary-sid", mpvPlayer.video.subtitleId(index) ?? "no").catch(() => undefined);
  }, [generation]); // eslint-disable-line react-hooks/exhaustive-deps

  const chooseSecondaryEmbedded = (track: SubtitleTrackInfo, byUser = true) => {
    setOutsideSecond(null);
    secondOutside.current = null;
    setSecondary({ key: `embedded:${track.index}`, label: embeddedSubtitleLabel(track, locale) });
    setSecondDelay(preferences?.secondSubtitleDelay ?? preferences?.subtitleDelay ?? 0);
    if (usingMpv) {
      void mpv.set("secondary-sid", mpvPlayer.video.subtitleId(track.index) ?? "no").catch((error) => toast(describeError(error), "error"));
    } else {
      setSecondaryCues([]);
      setSecondaryEmbedded(track.index);
    }
    setMenu(null);
    if (byUser) {
      forgetKept("second");
      rememberForTitle(session.title, { secondSubtitleLanguage: languageCode(track.language) });
    }
  };

  const clearSecondary = () => {
    setSecondary(null);
    setSecondaryEmbedded(null);
    setSecondaryCues([]);
    setOutsideSecond(null);
    secondOutside.current = null;
    setEditorShown(false);
    if (usingMpv) void mpv.set("secondary-sid", "no").catch(() => undefined);
    setMenu(null);
    forgetKept("second");
    rememberForTitle(session.title, { secondSubtitleLanguage: "" });
  };

  useEffect(() => {
    if (usingMpv) void mpv.set("sub-delay", subtitleDelay).catch(() => undefined);
  }, [usingMpv, subtitleDelay, generation]);
  useEffect(() => {
    if (usingMpv) void mpv.set("secondary-sub-delay", secondDelay).catch(() => undefined);
  }, [usingMpv, secondDelay, generation]);
  useEffect(() => {
    if (!usingMpv) return;
    mpvPlayer.video.onSubtitleText = (slot, text) => setMpvTexts((before) => (before[slot] === text ? before : { ...before, [slot]: text }));
    return () => {
      mpvPlayer.video.onSubtitleText = null;
    };
  }, [usingMpv, mpvPlayer.video]);

  useEffect(() => {
    if (!usingMpv || generation === 0) return;
    if (pickedAudio.current && audioTrack !== null) {
      const id = mpvPlayer.video.audioId(audioTrack);
      if (id !== null) void mpv.set("aid", id).catch(() => undefined);
    }
    outsideTracks.current.main = null;
    void mpv
      .stats(["container-fps"])
      .then((stats) => setFilmFps(Number(stats["container-fps"]) || 0))
      .catch(() => undefined);
    const external = externalSubtitle.current;
    if (external) {
      void showOutside(external, "main").catch((error) => toast(describeError(error), "error"));
    } else if (embeddedSubtitle !== null) {
      void mpv.set("sid", mpvPlayer.video.subtitleId(embeddedSubtitle) ?? "no").catch(() => undefined);
    }
  }, [generation]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!usingMpv || !subtitlesDecided.current || externalSubtitle.current) return;
    const selected = mpvPlayer.video.selectedSubtitle();
    if (selected.kind === "internal" && subtitleKey !== `embedded:${selected.index}`) {
      const track = mpvPlayer.tracks?.subtitles[selected.index];
      setEmbeddedSubtitle(selected.index);
      setSubtitleKey(`embedded:${selected.index}`);
      if (track) setSubtitleLabel(embeddedSubtitleLabel(track, locale));
    } else if (selected.kind === "none" && subtitleKey?.startsWith("embedded:")) {
      setEmbeddedSubtitle(null);
      setSubtitleKey(null);
    }
  }, [mpvPlayer.tracks]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (embeddedSubtitle !== null) setCues(embeddedCues);
  }, [embeddedCues, embeddedSubtitle]);

  const rememberSubtitles = (language: string | null, byUser: boolean, track?: SubtitleTrackInfo) => {
    subtitlesDecided.current = true;
    if (!byUser || (!language && !track)) return;
    forgetKept("main");
    rememberForTitle(session.title, {
      ...(language ? { subtitleLanguage: language } : {}),
      subtitleTitle: track?.title ?? "",
      subtitleSigns: track ? showsSignsOnly(track) : false,
    });
    const chosenLanguage = language || (track ? languageCode(track.language) : "");
    if (chosenLanguage) useSettings.getState().patch({ lastSubtitles: { language: chosenLanguage, signs: track ? showsSignsOnly(track) : false } });
  };

  /** The delay belongs to the subtitle: one from outside keeps its own, those in the file share the title's. */
  const rememberTiming = (outside: OutsideSubtitle, delay: number, guess = false) => {
    if (!source) return;
    const kept = Object.entries(useLibrary.getState().preferences[preferencesKey]?.subtitleTimings ?? {})
      .filter(([key]) => key !== timingKey(outside.key))
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, keptTimings - 1);
    rememberForTitle(session.title, { subtitleTimings: { ...Object.fromEntries(kept), [timingKey(outside.key)]: { ...outside.timing, delay, at: Date.now(), guess } } });
  };
  const timingKey = (key: string) => `${source?.infoHash.slice(0, 12)}:${source?.fileIndex}|${key}`;

  const shiftSubtitles = (step: number, slot: SubtitleSlot = "main") => {
    const second = slot === "second";
    const next = step === 0 ? 0 : clampDelay((second ? secondDelay : subtitleDelay) + step);
    const outside = second ? outsideSecond : outsideSubtitle;
    (second ? setSecondDelay : setSubtitleDelay)(next);
    if (outside) rememberTiming(outside, next);
    else rememberForTitle(session.title, second ? { secondSubtitleDelay: next } : { subtitleDelay: next });
    showHint(t(second ? "player.dual.delay.hint" : "player.delay.subtitles.hint", { value: formatDelay(next) }));
  };

  /** Hands the subtitle over with its times moved, so that every player, a television and the watch party get the same. */
  const showOutside = (outside: OutsideSubtitle, slot: SubtitleSlot): Promise<void> => {
    if (!usingMpv) {
      const moved = outside.cues.map((cue) => ({ ...cue, start: filmTimeOf(outside.timing, cue.start), end: filmTimeOf(outside.timing, cue.end) }));
      (slot === "main" ? setCues : setSecondaryCues)(moved);
      return Promise.resolve();
    }
    const latest = () => (slot === "main" ? externalSubtitle : secondOutside).current;
    const turn = outsideTurn.current[slot].then(async () => {
      if (latest()?.key !== outside.key) return;
      const before = outsideTracks.current[slot];
      const id = await mpvPlayer.video.addSubtitle(retimeSubtitles(outside.text, outside.timing), outside.label, slot === "main");
      outsideTracks.current[slot] = id;
      if (slot === "second" && id !== null) await mpv.set("secondary-sid", id);
      if (before !== null && before !== id) void mpv.command("sub-remove", before).catch(() => undefined);
    });
    outsideTurn.current[slot] = turn.catch(() => undefined);
    return turn;
  };

  const retime = (timing: SubtitleTiming, slot: SubtitleSlot = "main", guess = false) => {
    const outside = (slot === "main" ? externalSubtitle : secondOutside).current;
    if (!outside) return;
    const next = { ...outside, timing };
    if (slot === "main") {
      setOutsideSubtitle(next);
      externalSubtitle.current = next;
      setSubtitleDelay(0);
    } else {
      setOutsideSecond(next);
      secondOutside.current = next;
      setSecondDelay(0);
    }
    rememberTiming(next, 0, guess);
    void showOutside(next, slot).catch((error) => toast(describeError(error), "error"));
  };

  const shiftAudio = (step: number) => {
    const next = step === 0 ? 0 : clampDelay(audioDelay + step);
    setAudioDelay(next);
    if (externalAudio) {
      const borrowed = outside.current[externalAudio.url];
      if (borrowed) borrowed.delay = next;
    } else {
      rememberForTitle(session.title, { audioDelay: next });
    }
    showHint(t("player.delay.audio.hint", { value: formatDelay(next) }));
  };

  const formatDelay = (seconds: number) =>
    t("player.delay.value", { seconds: `${seconds > 0 ? "+" : seconds < 0 ? "−" : ""}${Math.abs(seconds).toLocaleString(locale, { minimumFractionDigits: 1 })}` });

  const showable = (track: SubtitleTrackInfo) => track.isText || usingMpv;

  const selectEmbeddedSubtitle = (track: SubtitleTrackInfo, byUser: boolean) => {
    setCues([]);
    setOutsideSubtitle(null);
    externalSubtitle.current = null;
    setSubtitleDelay(useLibrary.getState().preferences[preferencesKey]?.subtitleDelay ?? 0);
    if (usingMpv) void mpv.set("sid", mpvPlayer.video.subtitleId(track.index) ?? "no").catch((error) => toast(describeError(error), "error"));
    setEmbeddedSubtitle(track.index);
    setSubtitleKey(`embedded:${track.index}`);
    setSubtitleLabel(embeddedSubtitleLabel(track, locale));
    setMenu(null);
    rememberSubtitles(languageCode(track.language), byUser, track);
  };

  const applySubtitles = (bytes: ArrayBuffer, key: string, label: string, from: { language?: string; fps?: number; exact?: boolean; slot?: SubtitleSlot } = {}) => {
    const text = decodeSubtitleBytes(bytes, from.language);
    const parsed = parseSubtitles(text);
    if (parsed.length === 0) {
      toast(t("player.subtitles.noneInFile"), "error");
      return;
    }
    const saved = useLibrary.getState().preferences[preferencesKey]?.subtitleTimings?.[timingKey(key)];
    const outside: OutsideSubtitle = {
      key,
      label,
      text,
      cues: parsed,
      timing: saved ? { scale: saved.scale, shift: saved.shift } : from.exact ? asWritten : likelyTiming(parsed, from.fps ?? 0, filmFps, filmLength()),
      fps: from.fps ?? 0,
      exact: from.exact === true || (saved !== undefined && !saved.guess),
    };
    if (!saved && !isAsWritten(outside.timing)) rememberTiming(outside, 0, true);
    if (from.slot === "second") {
      setSecondaryEmbedded(null);
      setSecondaryCues([]);
      setSecondary({ key, label });
      setSecondDelay(saved?.delay ?? 0);
      setMenu(null);
      setOutsideSecond(outside);
      secondOutside.current = outside;
      if (from.language) rememberForTitle(session.title, { secondSubtitleLanguage: from.language });
      void showOutside(outside, "second").catch((error) => {
        clearSecondary();
        toast(describeError(error), "error");
      });
      return;
    }
    setEmbeddedSubtitle(null);
    setCues([]);
    setSubtitleKey(key);
    setSubtitleLabel(label);
    setSubtitleDelay(saved?.delay ?? 0);
    setMenu(null);
    setOutsideSubtitle(outside);
    externalSubtitle.current = outside;
    void showOutside(outside, "main").catch((error) => {
      setOutsideSubtitle(null);
      setSubtitleKey(null);
      toast(describeError(error), "error");
    });
  };

  const loadTorrentSubtitle = async (option: SubtitleOption, byUser = true, slot: SubtitleSlot = "main") => {
    if (!source) return;
    try {
      const response = await fetch(await streamUrl(source.infoHash, option.file.index));
      if (!response.ok) throw new Error("file_unreadable");
      applySubtitles(await response.arrayBuffer(), option.key, option.label, { language: option.languageCode ?? "", exact: true, slot });
      if (slot === "main") rememberSubtitles(option.languageCode, byUser);
    } catch (error) {
      toast(describeError(error), "error");
    }
  };

  const loadSubtitleFromDisk = async () => {
    if (!isDesktop) return;
    try {
      const picked = await backend.pickFile({ title: t("player.subtitles.fileDialog"), filterName: t("common.subtitles"), extensions: ["srt", "ass", "ssa", "vtt"] });
      if (!picked) return;
      applySubtitles(await backend.readFileBytes(picked), `disk:${baseName(picked)}`, baseName(picked), { slot: subtitleSlot });
    } catch (error) {
      toast(describeError(error), "error");
    }
  };

  const [online, setOnline] = useState<{ loading: boolean; items: (OnlineSubtitle & { sameRelease: boolean; rate: boolean | null })[] | null; error: string }>({
    loading: false,
    items: null,
    error: "",
  });
  const onlineError = (error: unknown) => {
    const code = onlineSubtitleErrors.find((known) => known === error);
    return code ? t(`errors.${code}`) : describeError(error);
  };

  const findOnlineSubtitles = async () => {
    if (!source) return;
    setMenu(null);
    setOnlinePanel(true);
    setOnline({ loading: true, items: null, error: "" });
    try {
      const wanted = [subtitleWish(preferences).language, settings.subtitleLanguage, language, "ru", "uk", "en", originalLanguage].filter(
        (code): code is string => Boolean(code) && code !== subtitlesOff,
      );
      const languages = [...new Set(wanted)].slice(0, onlineLanguagesAsked);
      setOnlineSearched(languages);
      const moviehash = isDesktop
        ? await Promise.race([
            backend.subtitleFileHash(source.infoHash, source.fileIndex).catch(() => null),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), hashWaitMs)),
          ])
        : null;
      const found = await backend.findOnlineSubtitles(onlineSubtitlesKey, {
        tmdbId: session.title.id,
        season: session.season ?? null,
        episode: session.episode ?? null,
        languages,
        moviehash,
      });
      const playing = `${source.torrentName} ${source.fileName}`;
      const items = found
        .map((item) => ({ ...item, shared: releaseFit(item.release, playing), rate: sameRate(item.fps, filmFps) }))
        .sort(
          (a, b) =>
            Number(b.hashMatch) - Number(a.hashMatch) ||
            languages.indexOf(a.language) - languages.indexOf(b.language) ||
            // A machine's translation and one part of a film cut in two are for when there is nothing else.
            Number(a.machineTranslated || a.parts > 1) - Number(b.machineTranslated || b.parts > 1) ||
            Number(b.shared >= sameReleaseFit && b.rate !== false) - Number(a.shared >= sameReleaseFit && a.rate !== false) ||
            Number(a.rate === false) - Number(b.rate === false) ||
            b.shared - a.shared ||
            Number(b.trusted) - Number(a.trusted) ||
            b.downloads - a.downloads,
        )
        .map(({ shared, ...item }) => ({ ...item, sameRelease: shared >= sameReleaseFit }));
      setOnline({ loading: false, items, error: "" });
      setOnlineLanguage(languages.find((code) => items.some((item) => item.language === code)) ?? items[0]?.language ?? "");
    } catch (error) {
      setOnline({ loading: false, items: null, error: onlineError(error) });
    }
  };

  const keptKey = (slot: SubtitleSlot) => (slot === "main" ? session.unitKey : `${session.unitKey}|second`);
  const forgetKept = (slot: SubtitleSlot) => {
    const { [keptKey(slot)]: forgotten, ...others } = useLibrary.getState().preferences[preferencesKey]?.onlineSubtitles ?? {};
    if (forgotten) rememberForTitle(session.title, { onlineSubtitles: others });
  };
  const openOnlineSubtitle = async (item: Omit<KeptSubtitle, "at">, slot: SubtitleSlot = "main") => {
    const bytes = await backend.downloadOnlineSubtitle(onlineSubtitlesKey, item.fileId);
    applySubtitles(bytes, `online:${item.fileId}`, item.label, { language: item.language, fps: item.fps, exact: item.exact, slot });
  };

  const loadOnlineSubtitle = async (item: OnlineSubtitle) => {
    const chosen = { fileId: item.fileId, language: item.language, label: languageName(item.language, locale) || item.release, fps: item.fps, exact: item.hashMatch };
    try {
      await openOnlineSubtitle(chosen, subtitleSlot);
      setOnlinePanel(false);
      if (subtitleSlot === "main") rememberSubtitles(item.language, true);
      const kept = Object.entries(useLibrary.getState().preferences[preferencesKey]?.onlineSubtitles ?? {})
        .sort(([, a], [, b]) => b.at - a.at)
        .slice(0, keptOnlineSubtitles - 1);
      rememberForTitle(session.title, { onlineSubtitles: { ...Object.fromEntries(kept), [keptKey(subtitleSlot)]: { ...chosen, at: Date.now() } } });
    } catch (error) {
      toast(onlineError(error), "error");
    }
  };

  const originalSound = (media.tracks?.audio ?? []).filter((track) => !track.externalFile).findIndex((track) => originalLanguage !== "" && languageCode(track.language) === originalLanguage);
  const jobOf = (outside: OutsideSubtitle | null) =>
    !outside || !source
      ? null
      : {
          key: `${source.infoHash}:${source.fileIndex}|${outside.key}`,
          infoHash: source.infoHash,
          fileIndex: source.fileIndex,
          // A voice-over starts after the words it translates; the original sound is what subtitles are timed to.
          track: Math.max(0, originalSound),
          lines: spokenLines(outside.cues),
          expected: scaleBetween(outside.fps, filmFps),
        };
  const mainJob = useMemo(() => jobOf(outsideSubtitle), [outsideSubtitle?.key, source?.id, filmFps, originalSound]); // eslint-disable-line react-hooks/exhaustive-deps
  const secondJob = useMemo(() => jobOf(outsideSecond), [outsideSecond?.key, source?.id, filmFps, originalSound]); // eslint-disable-line react-hooks/exhaustive-deps
  const announcedFit = useRef<Record<SubtitleSlot, string>>({ main: "", second: "" });
  const syncOptions = (slot: SubtitleSlot) => {
    const shownOutside = slot === "main" ? outsideSubtitle : outsideSecond;
    return {
      job: metadataReady ? (slot === "main" ? mainJob : secondJob) : null,
      automatic: shownOutside !== null && !shownOutside.exact,
      filmSeconds: filmLength,
      complete: fileProgress(torrent, source?.fileIndex ?? 0) >= 1,
      buffered,
      onFit: (timing: SubtitleTiming, byHand: boolean, sure: boolean) => {
        const outside = (slot === "main" ? externalSubtitle : secondOutside).current;
        if (!outside) return;
        const delay = slot === "main" ? subtitleDelay : secondDelay;
        const now = (filmTime() - outside.timing.shift) / outside.timing.scale;
        const moved = filmTimeOf(timing, now) - (filmTimeOf(outside.timing, now) + delay);
        const sameSpeed = Math.abs(timing.scale - outside.timing.scale) < 1e-6;
        if (sameSpeed && Math.abs(moved) < noticedShiftSeconds) {
          if (byHand) showHint(t("player.sync.already"));
          if (sure) rememberTiming(outside, delay);
          return;
        }
        const before = outside.timing;
        retime(timing, slot, !sure);
        // The first time is news; what is refined later, as more of the film arrives, is not.
        if (!byHand && announcedFit.current[slot] === outside.key && Math.abs(moved) < worthTellingSeconds) return;
        announcedFit.current[slot] = outside.key;
        toast(sameSpeed ? t("player.sync.done", { value: formatDelay(Math.round(moved * 10) / 10) }) : t("player.sync.doneSpeed"), "success", {
          label: t("player.sync.undo"),
          run: () => {
            if ((slot === "main" ? externalSubtitle : secondOutside).current?.key !== outside.key) return;
            retime(before, slot);
            (slot === "main" ? setSubtitleDelay : setSecondDelay)(delay);
          },
        });
      },
      onGiveUp: (state: "short" | "unsure", byHand: boolean) => {
        if (byHand) toast(t(state === "short" ? "player.sync.short" : "player.sync.unsure"), "info");
        else if (state === "unsure") toast(t("player.sync.unsure"), "info", { label: t("player.align.open"), run: () => setAligner(slot) });
      },
    };
  };
  const syncs = { main: useSubtitleSync(syncOptions("main")), second: useSubtitleSync(syncOptions("second")) };

  const dualLayout = useMemo(() => dualLayoutOf(settings.dualSubtitles), [settings.dualSubtitles]);
  const mainTrack = embeddedSubtitle !== null ? media.tracks?.subtitles[embeddedSubtitle] : undefined;
  const mainIsPicture = usingMpv && mainTrack !== undefined && !mainTrack.isText;
  const mainIsStyled = usingMpv && (outsideSubtitle ? /^\[script info\]/im.test(outsideSubtitle.text) : mainTrack?.codec === "ass");
  // Lines of a designed subtitle stand all over the film and pictures have no text: those mpv has to draw itself.
  const mainByMpv = usingMpv && (secondary === null || mini || mainIsPicture || (mainIsStyled && dualLayout.keepStyle));
  const shownLayout = mainByMpv && dualLayout.mainEdge === dualLayout.secondEdge ? { ...dualLayout, mainEdge: "bottom" as const, secondEdge: "top" as const } : dualLayout;
  const lineLooks: Record<SubtitleSlot, LineLook> = {
    main: { scale: settings.subtitleScale, color: subtitleColors[settings.subtitleColor], font: subtitleFonts[settings.subtitleFont].css, background: settings.subtitleBackground },
    second: {
      scale: settings.subtitleScale * dualLayout.secondScale,
      color: subtitleColors[dualLayout.secondColor],
      font: subtitleFonts[settings.subtitleFont].css,
      background: dualLayout.secondBackground,
    },
  };
  useEffect(() => {
    if (!usingMpv) return;
    void mpv.set("sub-visibility", mainByMpv).catch(() => undefined);
    void mpv.set("secondary-sub-visibility", false).catch(() => undefined);
  }, [usingMpv, mainByMpv, generation]);
  useEffect(() => {
    // Kinuza fell back to its own player in the middle of a film: the lines mpv timed until now are timed here.
    if (usingMpv || mpvChoice.mode !== "unavailable") return;
    if (externalSubtitle.current) void showOutside(externalSubtitle.current, "main");
    if (secondOutside.current) void showOutside(secondOutside.current, "second");
  }, [usingMpv, mpvChoice.mode]); // eslint-disable-line react-hooks/exhaustive-deps

  const disableSubtitles = () => {
    setOutsideSubtitle(null);
    externalSubtitle.current = null;
    if (usingMpv) void mpv.set("sid", "no").catch((error) => toast(describeError(error), "error"));
    setEmbeddedSubtitle(null);
    setCues([]);
    setSubtitleKey(null);
    setMenu(null);
    rememberSubtitles(subtitlesOff, true);
  };


  const selectAudio = (index: number) => {
    const video = videoRef.current;
    const tracks = video?.audioTracks;
    if (!video || !tracks) return;
    for (let i = 0; i < tracks.length; i++) tracks[i].enabled = i === index;
    video.currentTime = video.currentTime;
    setAudio((value) => ({ ...value, selected: index }));
    setMenu(null);
  };

  const applyAudioTrack = useCallback(
    (index: number) => {
      const tracks = media.tracks?.audio;
      const video = videoRef.current;
      const track = tracks?.[index];
      if (!tracks || !video || !track) return;
      if (usingMpv) {
        const id = mpvPlayer.video.audioId(index);
        if (id !== null) void mpv.set("aid", id).catch((error) => useUi.getState().toast(describeError(error), "error"));
        setAudioTrack(index);
        return;
      }
      if (conversionRef.current !== null) {
        setAudioTrack(index);
        setConversionStart(filmTime());
        return;
      }

      const builtIn = tracks.filter(playsUnconverted);
      const own = video.audioTracks;
      const position = builtIn.indexOf(track);
      const listsMatch = own !== undefined && own.length === builtIn.length;
      if (position >= 0 && listsMatch) {
        for (let i = 0; i < own.length; i++) own[i].enabled = i === position;
        video.currentTime = video.currentTime;
        setConvertedTrack(null);
      } else if (position === 0 && !listsMatch) {
        setConvertedTrack(null);
      } else {
        setConvertedTrack(index);
      }
      setAudioTrack(index);
    },
    [media.tracks, usingMpv, mpvPlayer.video],
  );

  const [probeWaitOver, setProbeWaitOver] = useState(false);
  useEffect(() => {
    setProbeWaitOver(false);
    if (!metadataReady) return;
    const timer = setTimeout(() => setProbeWaitOver(true), probeWaitMs);
    return () => clearTimeout(timer);
  }, [metadataReady, source?.id]);
  const probeSettled = !usingMpv || probed !== null || htmlMedia.ffmpegInstalled === false || probeWaitOver;

  useEffect(() => {
    const tracks = media.tracks?.audio;
    if (!tracks || tracks.length === 0 || !metadataReady || pickedAudio.current || !probeSettled) return;
    const wish = audioWish(preferences, originalLanguage);
    const asked = wish && !wish.original ? wish.language : "";
    if (!asked && !originalSettled) return;
    const wanted = asked || originalLanguage;
    const pickFrom = (list: AudioTrackInfo[]) =>
      list.find((track) => preferences?.audioTitle && track.title === preferences.audioTitle) ??
      (asked ? undefined : list.find(isOriginalTrack)) ??
      list.find((track) => (usingMpv ? track.isDefault : playsUnconverted(track))) ??
      list[0];
    const infoOf = (track: AudioTrackInfo) => soundInfo(track, locale, originalLanguage || undefined, audioGuess(track));
    const voiced = (list: AudioTrackInfo[]) => list.filter((track) => !commentaryTrackTitle.test(track.title) && infoOf(track).kind !== "commentary");
    const inLanguage = wanted ? tracks.filter((track) => languageCode(track.language) === wanted) : [];
    const savedVoice: VoiceLike | null =
      wish && !wish.original && wish.author ? { code: wish.language, kind: (wish.kind || null) as VoiceLike["kind"], author: wish.author } : null;
    const sameStudio = savedVoice ? voiced(tracks).find((track) => sameVoice(infoOf(track), savedVoice)) : undefined;
    const anyDub = wish && !wish.original && wish.kind === "dub" ? voiced(inLanguage).find((track) => infoOf(track).kind === "dub") : undefined;
    const bestVoice = asked && !wish?.fromTitle ? bestOf(voiced(inLanguage), infoOf, usingMpv) : undefined;
    const remembered = (preferences?.audioTitle ? tracks.find((track) => track.title === preferences.audioTitle) : undefined) ?? sameStudio ?? anyDub;
    const fallbackLanguage = settings.audioLanguage && settings.audioLanguage !== wanted ? settings.audioLanguage : "";
    const inFallback = fallbackLanguage ? voiced(tracks.filter((track) => languageCode(track.language) === fallbackLanguage)) : [];
    const choice =
      remembered ??
      bestVoice ??
      pickFrom(voiced(inLanguage)) ??
      pickFrom(inLanguage) ??
      bestOf(inFallback, infoOf, usingMpv) ??
      tracks.find(isOriginalTrack) ??
      (originalLanguage ? tracks.find((track) => languageCode(track.language) === originalLanguage) : undefined) ??
      tracks.find((track) => track.isDefault) ??
      tracks[0];
    pickedAudio.current = true;
    if (choice.index !== audioTrack) applyAudioTrack(choice.index);
    releaseStart();
  }, [media.tracks, metadataReady, originalLanguage, originalSettled, probeSettled, applyAudioTrack]); // eslint-disable-line react-hooks/exhaustive-deps

  const startVoice = async (stream: VoiceStream, at: number) => {
    const begin = Math.max(at, -stream.shift);
    const address = await voiceStreamUrl(stream.infoHash, stream.fileIndex, stream.track, stream.stretch * (begin + stream.shift), stream.stretch);
    if (voiceStream.current !== stream) return;
    const heard = () => mpvPlayer.video.tracks()?.audio ?? [];
    const mark = `/voice/${stream.infoHash}/${stream.fileIndex}`;
    for (const track of heard()) {
      if (!track.externalFile?.includes(mark) || track.externalFile === address) continue;
      const raw = mpvPlayer.video.audioId(track.index);
      if (raw !== null) await mpv.command("audio-remove", raw).catch(() => undefined);
    }
    setVoiceAt(begin);
    await mpv.set("audio-delay", audioDelayNow.current + begin).catch(() => undefined);
    await mpv.command("audio-add", address, "select").catch(() => undefined);
    const startedAt = Date.now();
    const added = () => heard().find((track) => track.externalFile === address);
    while (voiceStream.current === stream && !added() && Date.now() - startedAt < audioAttachWaitMs) await new Promise((resolve) => setTimeout(resolve, 250));
    const track = added();
    if (!track || voiceStream.current !== stream) return;
    const id = mpvPlayer.video.audioId(track.index);
    if (id !== null) await mpv.set("aid", id).catch(() => undefined);
    setAudioTrack(track.index);
    outside.current[address] = { key: stream.key, delay: audioDelayNow.current, guess: stream.guess, release: stream.release };
    setExternalAudio({ key: stream.key, url: address });
  };
  startVoiceNow.current = startVoice;

  const chooseAudioTrack = (track: AudioTrackInfo) => {
    const next = track.externalFile ? outside.current[track.externalFile] : undefined;
    if (voiceStream.current && track.externalFile !== externalAudio?.url) {
      voiceStream.current = null;
      clearTimeout(voiceRestart.current);
      setVoiceAt(0);
    }
    if (!track.externalFile || track.externalFile !== externalAudio?.url) setFilterStretch(1);
    if (externalAudio && externalAudio.url !== track.externalFile) {
      const left = outside.current[externalAudio.url];
      if (left) left.delay = audioDelay;
    }
    if (track.externalFile && next) {
      if (!externalAudio) delayBeforeBorrow.current = audioDelay;
      if (externalAudio?.url !== track.externalFile) setAudioDelay(next.delay);
      setExternalAudio({ key: next.key, url: track.externalFile });
    } else if (externalAudio) {
      setExternalAudio(null);
      setAudioDelay(delayBeforeBorrow.current);
    }
    pickedAudio.current = true;
    applyAudioTrack(track.index);
    setMenu(null);
    const voice = soundInfo(track, locale, originalLanguage || undefined, audioGuess(track));
    rememberForTitle(session.title, {
      ...(voice.code ? { audioLanguage: voice.code } : {}),
      audioTitle: track.title,
      audioAuthor: voice.author,
      audioKind: voice.kind ?? "",
      ...(voice.author ? { releaseVoice: voice.author } : {}),
    });
    if (voice.kind !== "commentary") {
      const original = isOriginalTrack(track) || voice.kind === "original" || (Boolean(voice.code) && voice.code === originalLanguage);
      useSettings.getState().patch({ lastVoice: { language: voice.code, author: voice.author, kind: voice.kind ?? "", original } });
    }
  };

  useConvertedAudio(videoRef, source ?? null, heardConverted, volume, muted, audioDelay);

  const deadChecked = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!source || deadChecked.current.has(source.id) || (metadataReady && !buffering)) return;
    const watched = source;
    const timer = setTimeout(() => {
      if (liveSourceId.current !== watched.id || deadChecked.current.has(watched.id) || partyRef.current?.active || playedSeconds.current > deadSourcePlayedSeconds) return;
      const byHash = useTorrents.getState().byHash;
      const live = byHash[watched.infoHash];
      if (!live || live.peers > 0 || live.downloadSpeed > 0 || fileProgress(live, watched.fileIndex) >= 1) return;
      deadChecked.current.add(watched.id);
      const rank = (item: Source) => {
        const other = byHash[item.infoHash];
        return fileProgress(other, item.fileIndex) >= 1 ? 3 : (other?.peers ?? 0) > 0 ? 2 : other ? 1 : 0;
      };
      const next = sources.filter((item) => item.infoHash !== watched.infoHash).sort((a, b) => rank(b) - rank(a))[0];
      void backend.appLog(
        `player: ${watched.infoHash.slice(0, 8)} gave no peers and no data for ${deadSourceMs / 1000}s, ${next ? `switching to ${next.infoHash.slice(0, 8)}` : "no other release to try"}`,
      );
      if (next) {
        switchSource(next);
        toast(t("player.deadSource.switched"), "info");
      } else {
        toast(t("player.deadSource.none"), "info");
      }
    }, deadSourceMs);
    return () => clearTimeout(timer);
  }, [source?.id, metadataReady, buffering]); // eslint-disable-line react-hooks/exhaustive-deps

  const rememberedTorrent = useRef("");
  useEffect(() => {
    if (!source || !playing || rememberedTorrent.current === source.infoHash) return;
    const watched = source;
    const timer = setTimeout(() => {
      if (liveSourceId.current !== watched.id || playedSeconds.current < familiarAfterSeconds) return;
      rememberedTorrent.current = watched.infoHash;
      if (useLibrary.getState().preferences[preferencesKey]?.lastTorrent !== watched.infoHash) rememberForTitle(session.title, { lastTorrent: watched.infoHash });
    }, familiarCheckMs);
    return () => clearTimeout(timer);
  }, [source?.id, playing]); // eslint-disable-line react-hooks/exhaustive-deps

  const heardAudio = audioTrack !== null ? media.tracks?.audio[audioTrack] : undefined;
  const partyTracks: { audio?: PartyTrack; sub?: PartyTrack } = {
    ...(heardAudio && audioTrack !== null
      ? { audio: { label: soundInfo(heardAudio, locale, originalLanguage || undefined, audioGuess(heardAudio)).name, lang: languageCode(heardAudio.language), kind: externalAudio ? "external" : "internal", index: audioTrack } }
      : {}),
    sub:
      subtitleKey === null
        ? { label: "", lang: "", kind: "none" }
        : subtitleKey.startsWith("embedded:")
          ? { label: subtitleLabel, lang: languageCode(media.tracks?.subtitles[Number(subtitleKey.slice(9))]?.language), kind: "internal", index: Number(subtitleKey.slice(9)) }
          : { label: subtitleLabel, lang: "", kind: "external" },
  };
  const shiftedOutside = (outside: OutsideSubtitle) => retimeSubtitles(outside.text, { ...outside.timing, shift: outside.timing.shift + subtitleDelay });
  const castJob = (): CastJob | null => {
    if (!source) return null;
    const tracks = media.tracks;
    const embedded = subtitleKey?.startsWith("embedded:") ? Number(subtitleKey.slice(9)) : null;
    const subtitle =
      embedded !== null
        ? { kind: "internal" as const, index: embedded, text: tracks?.subtitles[embedded]?.isText ?? true }
        : subtitleKey !== null && outsideSubtitle
          ? { kind: "external" as const, content: shiftedOutside(outsideSubtitle) }
          : null;
    saveProgress();
    return {
      session,
      source,
      start: filmTime(),
      duration: filmLength() || tracks?.duration || 0,
      audio: heardAudio && !heardAudio.externalFile ? audioTrack : null,
      subtitle,
      subtitleLabel: subtitle ? subtitleLabel : "",
      tracks: tracks ?? null,
      burn: false,
    };
  };
  const party = usePartyPlayback(
    {
      session,
      source,
      video: () => videoRef.current,
      preciseTime: () => (conversionRef.current ?? 0) + (usingMpv ? mpvPlayer.video.preciseTime : (videoRef.current?.currentTime ?? 0)),
      filmLength,
      seekTo,
      metadataReady,
      buffering,
      buffered,
      rate,
      setRate,
      finished: !!torrent && source !== undefined && (() => { const file = torrent.files.find((item) => item.index === source.fileIndex); return !!file && file.length > 0 && file.downloaded >= file.length; })(),
      downloadSpeed: torrent?.downloadSpeed ?? 0,
      tracks: partyTracks,
      subtitle: () => (outsideSubtitle ? { name: outsideSubtitle.label || "subtitles.srt", text: shiftedOutside(outsideSubtitle) } : null),
      applySubtitle: (name, text) => applySubtitles(new TextEncoder().encode(text).buffer as ArrayBuffer, `party:${name}`, name, { exact: true }),
      applyTracks: (audio, sub, from) => {
        const tracks = media.tracks;
        if (audio && audio.index !== undefined && audio.kind !== "external") {
          const track = tracks?.audio[audio.index];
          if (track) chooseAudioTrack(track);
        }
        if (!sub || sub.kind === "none") disableSubtitles();
        else if (sub.kind === "internal" && sub.index !== undefined) {
          const track = tracks?.subtitles[sub.index];
          if (track) selectEmbeddedSubtitle(track, true);
        } else requestSubtitles(from);
        setMenu(null);
      },
    },
    partyRef,
  );

  useEffect(() => {
    if (!metadataReady || subtitlesDecided.current) return;
    if (media.ffmpegInstalled === null || (media.ffmpegInstalled && media.tracks === null)) return;
    if (media.tracks && media.tracks.audio.length > 0 && audioTrack === null) return;
    subtitlesDecided.current = true;
    const kept = preferences?.onlineSubtitles?.[session.unitKey];
    if (kept) void openOnlineSubtitle(kept).catch(() => chooseByLanguage());
    else chooseByLanguage();
    const keptSecond = preferences?.onlineSubtitles?.[keptKey("second")];
    if (keptSecond) {
      void openOnlineSubtitle(keptSecond, "second").catch(() => undefined);
      return;
    }
    const second = preferences?.secondSubtitleLanguage;
    const track = second ? (media.tracks?.subtitles ?? []).find((item) => item.isText && languageCode(item.language) === second && !showsSignsOnly(item)) : undefined;
    const file = second && !track ? subtitleOptions.find((option) => option.languageCode === second) : undefined;
    if (track) chooseSecondaryEmbedded(track, false);
    else if (file) void loadTorrentSubtitle(file, false, "second");
  }, [metadataReady, media.tracks, media.ffmpegInstalled, audioTrack, subtitleOptions]); // eslint-disable-line react-hooks/exhaustive-deps

  const chooseByLanguage = () => {
    const wish = subtitleWish(preferences);
    const asked = wish.language;
    const wanted = asked || language;
    if (wanted === subtitlesOff) return;
    const savedTitle = preferences?.subtitleTitle;
    const sameTitle = savedTitle
      ? (media.tracks?.subtitles ?? []).find(
          (track) => showable(track) && track.title === savedTitle && (!asked || !languageCode(track.language) || languageCode(track.language) === asked),
        )
      : undefined;
    if (sameTitle) {
      selectEmbeddedSubtitle(sameTitle, false);
      return;
    }
    const heard = audioTrack !== null ? languageCode(media.tracks?.audio[audioTrack]?.language) : "";
    if (!asked && heard === wanted) return;

    const embedded = (media.tracks?.subtitles ?? []).filter((track) => showable(track) && languageCode(track.language) === wanted);
    const full =
      (wish.signs ? embedded.find((track) => showsSignsOnly(track)) : undefined) ??
      embedded.find((track) => track.isText && !showsSignsOnly(track)) ??
      embedded.find((track) => !showsSignsOnly(track)) ??
      embedded[0];
    const file = subtitleOptions.find((option) => option.languageCode === wanted);
    if (full) selectEmbeddedSubtitle(full, false);
    else if (file) void loadTorrentSubtitle(file, false);
  };

  heardTracks.current = {
    audio: audioTrack !== null ? languageCode(media.tracks?.audio[audioTrack]?.language) : "",
    subtitles: subtitleKey !== null,
  };

  const selectRate = (value: number) => {
    if (partyRef.current?.setRate(value)) {
      setMenu(null);
      return;
    }
    if (videoRef.current) videoRef.current.playbackRate = value;
    setRate(value);
    rememberForTitle(session.title, { rate: value });
    setMenu(null);
  };

  useEffect(() => {
    if (usingMpv || !playing || muted) return;
    const timer = setTimeout(() => {
      const video = videoRef.current;
      if (video && video.currentTime > 2 && video.webkitAudioDecodedByteCount === 0) setSilentAudio(true);
    }, silentAudioCheckDelayMs);
    return () => clearTimeout(timer);
  }, [playing, muted, url]);


  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) {
      playNext();
      return;
    }
    const timer = setTimeout(() => setCountdown((value) => (value === null ? null : value - 1)), 1000);
    return () => clearTimeout(timer);
  }, [countdown, playNext]);

  const dropCheck = useRef({ last: -1, bad: 0 });
  useEffect(() => {
    dropCheck.current = { last: -1, bad: 0 };
  }, [source?.id, sessionQuality, upscaleLevel]);

  useEffect(() => {
    if (!usingMpv || !settings.autoSimplify || !playing || buffering || (sessionQuality === "fast" && upscaleLevel === "off")) return;
    const timer = setInterval(() => {
      void mpv
        .stats(["frame-drop-count", "decoder-frame-drop-count", "current-vo"])
        .then((stats) => {
          // The tablet's own decoder shows this film: mpv has no picture to make simpler.
          if (stats["current-vo"] === "media3") return;
          const dropped = Number(stats["frame-drop-count"] ?? 0) + Number(stats["decoder-frame-drop-count"] ?? 0);
          const check = dropCheck.current;
          check.bad = check.last >= 0 && dropped - check.last > droppedFramesPerCheck ? check.bad + 1 : 0;
          check.last = dropped;
          if (check.bad < badChecksToSimplify) return;
          check.bad = 0;
          if (upscaleLevel !== "off") {
            setUpscaleDropped(true);
            toast(t("player.upscale.dropped"), "info", { label: t("player.quality.restore"), run: () => setUpscaleDropped(false) });
            return;
          }
          const next = qualitySteps[Math.min(qualitySteps.length - 1, qualitySteps.indexOf(sessionQuality) + 1)];
          setSessionQuality(next);
          toast(t("player.quality.simplified"), "info", {
            label: t("player.quality.restore"),
            run: () => setSessionQuality(wantedQuality),
          });
        })
        .catch(() => {
          // A tablet that upscaling has overwhelmed does not even answer in time.
          if (!isAndroid || upscaleLevel === "off") return;
          setUpscaleDropped(true);
          toast(t("player.upscale.dropped"), "info");
        });
    }, healthCheckMs);
    return () => clearInterval(timer);
  }, [usingMpv, settings.autoSimplify, playing, buffering, sessionQuality, upscaleLevel]); // eslint-disable-line react-hooks/exhaustive-deps

  const diagnosticsDrops = useRef(-1);
  useEffect(() => {
    if (!metadataReady || !source) return;
    const torrent = useTorrents.getState().byHash[source.infoHash];
    const onDisk = Math.round(fileProgress(torrent, source.fileIndex) * 100);
    const mode = torrent?.files.some((file) => file.included) ? "download" : "online";
    void backend.appLog(
      `player: start ${session.unitKey} via ${usingMpv ? "mpv" : "html"} file="${source.fileName}" size=${Math.round(source.size / 1048576)}MB quality=${source.quality || "-"} torrent=${source.infoHash.slice(0, 8)} mode=${mode} on_disk=${onDisk}% video=${media.tracks?.videoCodec || "-"} subtitles=${(media.tracks?.subtitles ?? []).map((track) => `${track.language || "?"}:${track.codec || "?"}`).join(",") || "-"}`,
    );
    diagnosticsDrops.current = -1;
  }, [metadataReady, source?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!usingMpv || !playing) return;
    const report = () => {
      void mpv
        .stats()
        .then((stats) => {
          const dropped = Number(stats["frame-drop-count"] ?? 0) + Number(stats["decoder-frame-drop-count"] ?? 0);
          const fresh = diagnosticsDrops.current < 0 ? 0 : Math.max(0, dropped - diagnosticsDrops.current);
          diagnosticsDrops.current = dropped;
          const number = (name: string, digits = 0) => {
            const value = Number(stats[name]);
            return Number.isFinite(value) ? value.toFixed(digits) : "-";
          };
          void backend.appLog(
            `player: health at ${Math.round(filmTime())}s ${stats["video-codec"] ?? "-"} ${number("width")}x${number("height")} hwdec=${stats["hwdec-current"] ?? "-"} vo=${stats["current-vo"] ?? "-"} fps=${number("estimated-vf-fps", 1)}/${number("container-fps", 1)} display=${number("display-fps", 1)}/${number("estimated-display-fps", 1)} jitter=${number("vsync-jitter", 3)} sync=${stats["video-sync"] ?? "-"} ao=${stats["current-ao"] ?? "-"} bitrate=${Math.round(Number(stats["video-bitrate"] ?? 0) / 1000)}kbps cache_ahead=${number("demuxer-cache-duration", 1)}s dropped_last_30s=${fresh} dropped_total=${dropped} speed=${number("speed", 2)} quality=${sessionQuality} upscale=${upscaleLevel}`,
          );
        })
        .catch(() => undefined);
    };
    const first = setTimeout(report, firstDiagnosticsMs);
    const timer = setInterval(report, diagnosticsEveryMs);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [usingMpv, playing, sessionQuality]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!usingMpv || !metadataReady) return;
    const timer = setTimeout(() => {
      void mpv
        .stats()
        .then((stats) => {
          const value = (name: string) => {
            const raw = stats[name];
            if (raw === undefined || raw === null || raw === "") return "-";
            return Array.isArray(raw) ? raw.join("+") : String(raw);
          };
          void backend.appLog(
            `player: setup gpu=${value("current-gpu-context")} vo=${value("current-vo")} hwdec=${value("hwdec-current")} display=${value("display-names")} ${value("display-width")}x${value("display-height")}@${value("display-fps")} scale=${value("display-hidpi-scale")} sync=${value("video-sync")} ao=${value("current-ao")} device=${value("audio-device")} audio=${value("audio-codec-name")} ${value("audio-params/samplerate")}Hz ${value("audio-params/channel-count")}ch pixels=${value("video-params/pixelformat")}->${value("video-out-params/pixelformat")} peak=${value("video-params/sig-peak")} window=${window.innerWidth}x${window.innerHeight}@${window.devicePixelRatio} focused=${document.hasFocus()} ${value("mpv-version")} ffmpeg=${value("ffmpeg-version")}`,
          );
        })
        .catch(() => undefined);
    }, setupLogDelayMs);
    return () => clearTimeout(timer);
  }, [usingMpv, metadataReady, source?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const clockWarned = useRef(false);
  const lastStallAt = useRef(0);
  useEffect(() => {
    lastStallAt.current = performance.now();
  }, [buffering]);
  useEffect(() => {
    if (!usingMpv || !playing) return;
    const rateNow = () => videoRef.current?.playbackRate || 1;
    let last = { time: filmTime(), at: performance.now(), rate: rateNow() };
    let bad = 0;
    const timer = setInterval(() => {
      const now = { time: filmTime(), at: performance.now(), rate: rateNow() };
      const wall = (now.at - last.at) / 1000;
      const ratio = (now.time - last.time) / (wall * now.rate);
      const counted =
        !bufferingNow.current &&
        lastStallAt.current < last.at - clockCheckLeewayMs &&
        now.rate === last.rate &&
        !holdSpeed.current.active &&
        Date.now() - lastSeekAt.current > clockCheckMs * 2 &&
        ratio > 0 &&
        ratio < clockJumpRatio;
      last = now;
      if (!counted) return;
      bad = ratio > clockFastRatio ? bad + 1 : 0;
      if (bad < clockBadChecks) return;
      bad = 0;
      if (clockWarned.current) return;
      void mpv
        .stats()
        .catch(() => ({}) as Record<string, unknown>)
        .then((stats) => {
          const value = (name: string) => (stats[name] === undefined ? "-" : String(stats[name]));
          const actual = Number(stats.speed);
          if (Number.isFinite(actual) && Math.abs(actual - now.rate) > 0.01) {
            void backend.appLog(`player: mpv speed was ${actual} while ${now.rate} was chosen, setting it back`);
            void mpv.set("speed", now.rate).catch(() => undefined);
            return;
          }
          while (clockFallbacks[clockFallback] && clockFallbacks[clockFallback] === stats["video-sync"]) clockFallback += 1;
          const next = clockFallbacks[clockFallback];
          if (next) clockFallback += 1;
          else clockWarned.current = true;
          void backend.appLog(
            `player: video ran ${ratio.toFixed(1)}x faster than the clock at ${Math.round(now.time)}s speed=${value("speed")} sync=${value("video-sync")} display=${value("display-fps")}/${value("estimated-display-fps")} jitter=${value("vsync-jitter")} ao=${value("current-ao")} device=${value("audio-device")}${next ? `, switching video sync to ${next}` : ", nothing left to switch"}`,
          );
          setClockStep(clockFallback);
        });
    }, clockCheckMs);
    return () => clearInterval(timer);
  }, [usingMpv, playing, source?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!buffering || !metadataReady || !source || playedSeconds.current < 5) return;
    const startedAt = Date.now();
    const position = Math.round(filmTime());
    const afterSeek = startedAt - lastSeekAt.current < 4000;
    return () => {
      const waited = (Date.now() - startedAt) / 1000;
      if (waited < stallLogSeconds) return;
      const torrent = useTorrents.getState().byHash[source.infoHash];
      void backend.appLog(
        `player: waited ${waited.toFixed(1)}s for video at ${position}s ${afterSeek ? "after a seek" : "while playing"} torrent=${source.infoHash.slice(0, 8)} on_disk=${Math.round(fileProgress(torrent, source.fileIndex) * 100)}% speed=${Math.round((torrent?.downloadSpeed ?? 0) / 1024)}KB/s peers=${torrent?.peers ?? 0}`,
      );
    };
  }, [buffering, metadataReady]); // eslint-disable-line react-hooks/exhaustive-deps

  const stalls = useRef<number[]>([]);
  useEffect(() => {
    stalls.current = [];
    setSlowSource(false);
    setSlowDismissed(false);
  }, [source?.id]);

  useEffect(() => {
    if (!buffering || !metadataReady || !source || playedSeconds.current < 5) return;
    if (fileProgress(useTorrents.getState().byHash[source.infoHash], source.fileIndex) >= 1) return;
    const afterSeek = Date.now() - lastSeekAt.current < 4000;
    const note = () => {
      const now = Date.now();
      stalls.current = [...stalls.current.filter((at) => now - at < stallWindowMs), now];
      if (stalls.current.length >= stallsToSuggest) setSlowSource(true);
    };
    const short = setTimeout(() => {
      if (!afterSeek) note();
    }, 2500);
    const long = setTimeout(() => setSlowSource(true), stallLongSeconds * 1000);
    return () => {
      clearTimeout(short);
      clearTimeout(long);
    };
  }, [buffering, metadataReady]); // eslint-disable-line react-hooks/exhaustive-deps

  const sourceTarget = (season: number) => {
    const pageTarget = useUi.getState().pageTarget;
    if (pageTarget && pageTarget.title.id === session.title.id && pageTarget.title.type === session.title.type) {
      return { ...pageTarget, defaultSeason: season };
    }
    const details = titleDetails.data;
    return {
      title: session.title,
      originalTitle: details?.originalTitle,
      originalLanguage: details?.language,
      seasons: details?.seasons ?? [],
      defaultSeason: season,
    };
  };

  const playEpisode = (episode: Episode) => {
    if (episode.season === session.season && episode.episode === session.episode) return;
    setEpisodesShown(false);
    saveProgress();
    play({
      title: session.title,
      unitKey: unitKey("tv", session.title.id, episode.season, episode.episode),
      season: episode.season,
      episode: episode.episode,
      episodeName: episode.name,
    });
  };

  const findEpisode = (episode: Episode) => {
    saveProgress();
    closePlayer();
    useUi.getState().openAddSource({ target: sourceTarget(episode.season) });
  };

  const findOther = () => {
    saveProgress();
    closePlayer();
    useUi.getState().openAddSource({ target: sourceTarget(session.season ?? 1) });
  };

  const findLighter = (filter: string) => {
    const pageTarget = useUi.getState().pageTarget;
    const target =
      pageTarget && pageTarget.title.id === session.title.id && pageTarget.title.type === session.title.type
        ? pageTarget
        : { title: session.title, seasons: [], defaultSeason: session.season ?? 1 };
    const prefs = useSettings.getState().trackerPrefs;
    useSettings.getState().patch({ trackerPrefs: { ...prefs, resolutions: [filter] } });
    saveProgress();
    closePlayer();
    useUi.getState().openAddSource({ target });
  };

  useMediaSession({
    native: usingMpv || isLinux,
    title: session.title.title,
    subtitle:
      session.episode !== undefined
        ? `${episodeText(session.season, session.episode)}${session.episodeName ? ` — ${session.episodeName}` : ""}`
        : session.title.year,
    cover: imageUrl(titleDetails.data?.seasons.find((item) => item.seasonNumber === session.season)?.poster ?? session.title.poster, "w500"),
    duration,
    playing,
    position: filmTime,
    controls: {
      play: () => void videoRef.current?.play()?.catch(() => undefined),
      pause: () => videoRef.current?.pause(),
      toggle: togglePlay,
      next: nextEpisode ? playNext : null,
      seekBy,
      seekTo,
      stop: () => videoRef.current?.pause(),
    },
  });

  const onEnded = () => {
    if (endedRef.current) return;
    endedRef.current = true;
    saveProgress();
    setEnded(true);
    if (sleepAt === "end") setSleepAt(null);
    if (nextEpisode && goesOn && !partyRef.current?.blocksNext) setCountdown(nextEpisodeCountdownSeconds);
  };
  const endedRef = useRef(false);
  endedRef.current = ended;
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;

  useEffect(() => {
    if (ended || failed || duration < upNextMinDurationSeconds || current < duration - stuckEndSeconds) return;
    const timer = setTimeout(() => {
      if (filmTime() >= filmLength() - stuckEndSeconds) onEndedRef.current();
    }, stuckEndWaitMs);
    return () => clearTimeout(timer);
  }, [current, duration, ended, failed, filmTime, filmLength]);

  const handlers: MediaHandlers = {
    onPlay: () => {
      setPlaying(true);
      partyRef.current?.localPaused(false);
    },
    onPause: () => {
      setPlaying(false);
      saveProgress();
      partyRef.current?.localPaused(true);
    },
    onWaiting: () => setBuffering(true),
    onPlaying: () => {
      setBuffering(false);
      setEnded(false);
    },
    onLoadedMetadata: () => {
      const video = videoRef.current;
      if (!video) return;
      video.playbackRate = rate;
      if (conversionRef.current !== null) {
        setDuration(statedLength.current);
      } else {
        setDuration(video.duration);
        if (!usingMpv && resumeAt.current > 0 && resumeAt.current < video.duration - 5) video.currentTime = resumeAt.current;
      }
      resumeAt.current = 0;
      if (!usingMpv) setAudio(readAudioOptions(video));
      setMetadataReady(true);
      setResolution(video.videoWidth > 0 ? `${video.videoWidth}×${video.videoHeight}` : "");
      const detected = qualityFromSize(video.videoWidth, video.videoHeight);
      if (detected && source && !source.quality) useLibrary.getState().setSourceQuality(session.unitKey, source.id, detected);
    },
    onDurationChange: () => {
      const video = videoRef.current;
      if (video && conversionRef.current === null) setDuration(video.duration);
    },
    onTimeUpdate: () => {
      const time = filmTime();
      const previous = lastPlayedAt.current;
      lastPlayedAt.current = time;
      if (previous !== null && playing && !buffering) {
        const step = time - previous;
        if (step > 0 && step <= naturalStepSeconds * Math.max(1, rate)) {
          playedSeconds.current += step;
          if (rate > fastRate) fastSeconds.current += step;
        }
      }
      if (Math.abs(time - shownTime.current) < (watchingOnly.current ? hiddenClockStepSeconds : clockStepSeconds)) return;
      shownTime.current = time;
      setCurrent(time);
    },
    onProgress: () => {
      if (usingMpv) {
        setBuffered(mpvPlayer.video.bufferedRanges.map((range) => ({ start: range.start, end: range.end })));
        return;
      }
      const ranges = videoRef.current?.buffered;
      if (!ranges) return;
      const offset = conversionRef.current ?? 0;
      setBuffered(Array.from({ length: ranges.length }, (_, index) => ({ start: offset + ranges.start(index), end: offset + ranges.end(index) })));
    },
    onSeeked: () => saveProgress(),
    onEnded: () => onEnded(),
    onError: () => {
      if (!usingMpv && conversionRef.current === null && media.tracks) {
        startConversion();
        return;
      }
      setFailed(true);
      setBuffering(false);
    },
  };
  mpvPlayer.video.handlers = handlers;

  const openExternally = async () => {
    if (!source) return;
    try {
      videoRef.current?.pause();
      const name = await backend.openExternal(source.infoHash, source.fileIndex);
      toast(t("player.openedIn", { player: name }), "success");
    } catch (error) {
      toast(describeError(error), "error");
    }
  };


  const hadSource = useRef(false);
  useEffect(() => {
    if (source) {
      hadSource.current = true;
      return;
    }
    if (!hadSource.current) return;
    hadSource.current = false;
    toast(t("player.sourceGone"), "info");
    closePlayer();
  }, [source?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!source) {
    return (
      <div className={`player is-${placement}`}>
        <div className="player__center">
          <TriangleAlert size={40} />
          <strong>{t("player.noSource")}</strong>
          <button className="button button--primary" onClick={closePlayer}>
            {t("common.back")}
          </button>
        </div>
      </div>
    );
  }

  const downloaded = fileProgress(torrent, source.fileIndex);
  const bufferedAhead = downloaded >= 1 ? [] : buffered.filter((range) => range.start <= current + 1 && range.end > current);
  const subtitle =
    session.episode !== undefined
      ? `${episodeText(session.season, session.episode)}${session.episodeName ? ` — ${session.episodeName}` : ""}`
      : session.title.year;
  const VolumeIcon = muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;
  const onSecond = subtitleSlot === "second";
  const shownKey = onSecond ? (secondary?.key ?? null) : subtitleKey;
  const shownOutside = onSecond ? outsideSecond : outsideSubtitle;
  const shownDelay = onSecond ? secondDelay : subtitleDelay;
  const alignedSubtitle = aligner === "second" ? outsideSecond : outsideSubtitle;
  const subtitleStyle = {
    fontSize: `${settings.subtitleScale}em`,
    fontFamily: subtitleFonts[settings.subtitleFont].css,
    color: subtitleColors[settings.subtitleColor],
    bottom: `calc(var(--subtitle-bottom) + ${settings.subtitlePosition}%)`,
  } as React.CSSProperties;
  const pictureStyle: React.CSSProperties = {
    transform: zoom !== 1 ? `scale(${zoom})` : undefined,
    ...(aspect !== "auto" ? { objectFit: "fill", aspectRatio: aspect.replace(":", " / "), width: "auto", height: "100%", maxWidth: "100%", margin: "auto" } : {}),
  };
  const currentRank = qualityRank(source.quality);
  const lighterSources = sources.filter((item) => item.id !== source.id && qualityRank(item.quality) > 0 && qualityRank(item.quality) < currentRank);
  const lighterFilter = currentRank >= 2000 ? "1080" : currentRank >= 1000 ? "720" : null;
  const slowShown = slowSource && !slowDismissed && downloaded < 1 && !failed;

  return (
    <div
      ref={rootRef}
      className={`player is-${placement} ${controlsShown ? "" : "is-idle"} ${mini || placement === "docked" ? "is-mini" : ""}`}
      onMouseMove={() => {
        if (!touchControls.echoes()) wakeControls();
      }}
      onMouseDown={() => {
        if (touchControls.echoes()) return;
        attended();
        wakeControls();
      }}
      onMouseEnter={() => {
        hovered.current = true;
      }}
      onMouseLeave={() => {
        hovered.current = false;
      }}
    >
      {usingMpv && (
        <div
          className="player__surface"
          onClick={clickPicture}
          onDoubleClick={() => {
            if (!touchControls.echoes()) toggleFullscreen();
          }}
          {...touchControls.handlers}
        />
      )}

      {url && mpvChoice.mode === "unavailable" && (
        <video
          ref={videoRef}
          key={url}
          src={url}
          crossOrigin="anonymous"
          style={pictureStyle}
          autoPlay
          onClick={clickPicture}
          onDoubleClick={toggleFullscreen}
          onPlay={handlers.onPlay}
          onPause={handlers.onPause}
          onWaiting={handlers.onWaiting}
          onPlaying={handlers.onPlaying}
          onCanPlay={() => setBuffering(false)}
          onLoadedMetadata={handlers.onLoadedMetadata}
          onLoadedData={(event) => {
            // The converted HLS playlist grows while it plays, so WebKit treats it as live and starts at its newest segment.
            if (conversionRef.current !== null && event.currentTarget.currentTime > 1) event.currentTarget.currentTime = 0;
          }}
          onDurationChange={handlers.onDurationChange}
          onTimeUpdate={handlers.onTimeUpdate}
          onProgress={handlers.onProgress}
          onSeeked={handlers.onSeeked}
          onEnded={handlers.onEnded}
          onError={handlers.onError}
        />
      )}

      {secondary === null && subtitleText && (
        <div className={`player__subtitle player__subtitle--${settings.subtitleBackground}`} style={subtitleStyle}>
          <span>{subtitleText}</span>
        </div>
      )}
      {secondary !== null && !mini && (
        <SubtitleLayer
          main={mainByMpv ? "" : usingMpv ? mpvTexts.main : subtitleText}
          second={usingMpv ? mpvTexts.second : secondaryText}
          mainDrawn={!mainByMpv && subtitleKey !== null}
          looks={lineLooks}
          layout={shownLayout}
          editing={editorShown}
          onLayout={(layout) => settings.patch({ dualSubtitles: layout })}
        />
      )}

      {askStill && (
        <div className="player__still">
          <strong>{t("player.still.title")}</strong>
          <button className="button button--primary" onClick={stillHere}>
            {t("player.still.yes")}
          </button>
        </div>
      )}
      {placement !== "full" && (
        <div className="player__place">
          {placement === "docked" && (
            <button className="player__place-button" aria-label={t("player.place.back")} title={t("player.place.back")} onClick={onReturn}>
              <ArrowLeft size={16} />
            </button>
          )}
          {placement === "inline" && (
            <button className="player__place-button" aria-label={t("player.place.theater")} title={t("player.place.theater")} onClick={toggleTheater}>
              <Maximize size={15} />
            </button>
          )}
          <button className="player__place-button" aria-label={t("player.place.close")} title={t("player.place.close")} onClick={close}>
            <X size={16} />
          </button>
        </div>
      )}
      <PartyPlayerOverlay active={party.active} foreign={party.foreign} />
      <div className="player__top" data-tauri-drag-region={placement === "full" ? true : undefined}>
        <button
          className="player__back"
          aria-label={t("common.back")}
          onClick={() => {
            if (!onPage) close();
            else if (fullscreen) toggleFullscreen();
            else if (mini) toggleMini();
            else usePlayerPlacement.getState().setExpanded(false);
          }}
        >
          <ArrowLeft size={22} />
        </button>
        <div className="player__title" data-tauri-drag-region={placement === "full" ? true : undefined}>
          <strong>{session.title.title}</strong>
          <span>{subtitle}</span>
        </div>
        {torrent && downloaded < 1 && (
          <div className="player__stats">
            <span>{Math.floor(downloaded * 100)}%</span>
            <span>↓ {formatSpeed(torrent.downloadSpeed)}</span>
            <span>
              <Users size={12} /> {torrent.peers}
            </span>
          </div>
        )}
        {!fullscreen && placement === "full" && <WindowButtons />}
      </div>

      <div className="player__center">
        {failed ? (
          <div className="player__message">
            <TriangleAlert size={36} />
            <strong>{t("player.failed.title")}</strong>
            <p>{t("player.failed.reason")} {externalPlayer ? t("player.failed.openExternal") : t("player.failed.installExternal")}</p>
            <div className="player__message-actions">
              {media.ffmpegInstalled === false && (
                <button className="button button--primary" disabled={media.installing} onClick={media.install}>
                  {media.installing
                    ? t("player.convert.installing", { percent: Math.round(media.installProgress * 100) })
                    : t("player.convert.install", { size: formatBytes(media.installBytes) })}
                </button>
              )}
              {externalPlayer && (
                <button className="button button--primary" onClick={() => void openExternally()}>
                  <ExternalLink size={16} />
                  {t("player.openIn", { player: externalPlayer })}
                </button>
              )}
              {sources.length > 1 && (
                <button className="button" onClick={() => setMenu("quality")}>
                  {t("player.otherQuality")}
                </button>
              )}
              {usingMpv && (
                <button className="button" onClick={switchToBuiltIn}>
                  {t("player.mpv.useBuiltIn")}
                </button>
              )}
            </div>
          </div>
        ) : countdown !== null && nextEpisode ? (
          <div className="player__message">
            <strong>{t("player.next.countdown", { seconds: countdown })}</strong>
            <p>
              {nextEpisode.episode}. {nextEpisode.name}
            </p>
            <div className="player__message-actions">
              <button className="button button--primary" onClick={playNext}>
                <SkipForward size={16} />
                {t("player.next.watchNow")}
              </button>
              <button className="button" onClick={() => setCountdown(null)}>
                {t("common.cancel")}
              </button>
            </div>
          </div>
        ) : ended ? (
          <div className="player__message">
            <strong>{t("player.ended")}</strong>
            {nextCandidate && (
              <p>
                {t("player.upNext.title")}: {episodeText(nextCandidate.season, nextCandidate.episode)} · {nextCandidate.name}
              </p>
            )}
            <div className="player__message-actions">
              {nextEpisode ? (
                <button className="button button--primary" onClick={playNext}>
                  <SkipForward size={16} />
                  {t("player.next")}
                </button>
              ) : nextCandidate ? (
                <button className="button button--primary" onClick={() => findEpisode(nextCandidate)}>
                  {t("player.episodes.findNext")}
                </button>
              ) : null}
              <button className="button" onClick={() => seekTo(0)}>
                <RotateCcw size={16} />
                {t("player.restart")}
              </button>
              <button className={`button ${nextCandidate ? "" : "button--primary"}`} onClick={close}>
                {t("common.close")}
              </button>
            </div>
          </div>
        ) : mpvChoice.mode === "installing" ? (
          <div className="player__message">
            <LoaderCircle size={36} className="spin" />
            <strong>{t("player.mpv.installing", { percent: Math.round(mpvChoice.progress * 100) })}</strong>
            <div className="player__message-actions">
              <button className="button" onClick={switchToBuiltIn}>
                {t("player.mpv.skip")}
              </button>
            </div>
          </div>
        ) : buffering || startHeld ? (
          <div className="player__buffering">
            <LoaderCircle size={46} className="spin" />
            {torrent && downloaded < 1 && (
              <span>
                {torrent.peers > 0
                  ? t("player.buffering.loading", { speed: formatSpeed(torrent.downloadSpeed), peers: torrent.peers })
                  : t("player.buffering.searching")}
              </span>
            )}
          </div>
        ) : null}
      </div>

      <ScrubReadout ref={scrubReadout} thumbnail={thumbnail} />
      <LevelGauge ref={levelGauge} />

      {hint && <div className="player__hint">{hint.text}</div>}

      {!failed && (media.installing || (silentAudio && media.ffmpegInstalled === false)) && (
        <div className="player__notice">
          <TriangleAlert size={16} />
          {media.installing ? (
            <span>{t("player.audioModule.downloading", { percent: Math.round(media.installProgress * 100) })}</span>
          ) : (
            <>
              <span>
                {media.installFailed
                  ? t("player.audioModule.failed")
                  : t("player.audioModule.needed", { size: formatBytes(media.installBytes) })}
              </span>
              <button className="button button--small button--primary" onClick={media.install}>
                {media.installFailed ? t("common.retry") : t("player.audioModule.install")}
              </button>
              {externalPlayer && (
                <button className="button button--small" onClick={() => void openExternally()}>
                  {t("player.openIn", { player: externalPlayer })}
                </button>
              )}
              <button className="button button--small" onClick={() => setSilentAudio(false)}>
                {t("player.hide")}
              </button>
            </>
          )}
        </div>
      )}

      {editorShown && secondary !== null && (
        <SubtitleEditor
          layout={dualLayout}
          shown={shownLayout}
          look={{ scale: settings.subtitleScale, color: settings.subtitleColor, background: settings.subtitleBackground }}
          colors={subtitleColors}
          styled={mainIsStyled}
          delays={{ main: formatDelay(subtitleDelay), second: formatDelay(secondDelay) }}
          onLayout={(layout) => settings.patch({ dualSubtitles: layout })}
          onLook={(change) =>
            settings.patch({
              ...(change.scale !== undefined ? { subtitleScale: change.scale } : {}),
              ...(change.color ? { subtitleColor: change.color } : {}),
              ...(change.background ? { subtitleBackground: change.background } : {}),
            })
          }
          onDelay={(slot, step) => shiftSubtitles(step, slot)}
          onClose={() => setEditorShown(false)}
        />
      )}

      {aligner && alignedSubtitle && (
        <SubtitleAligner
          key={aligner}
          cues={alignedSubtitle.cues}
          timing={{ ...alignedSubtitle.timing, shift: alignedSubtitle.timing.shift + (aligner === "main" ? subtitleDelay : secondDelay) }}
          time={filmTime}
          filmFps={filmFps}
          onTiming={(timing) => retime(timing, aligner)}
          onClose={() => setAligner(null)}
        />
      )}

      {onlinePanel && (
        <div className="player__panel" role="dialog" aria-label={t("player.subtitles.online.title")}>
          <div className="player__panel-head">
            <div>
              <strong>{t("player.subtitles.online.title")}</strong>
              <p>{t("player.subtitles.online.hint")}</p>
            </div>
            <button className="icon-button" aria-label={t("common.close")} onClick={() => setOnlinePanel(false)}>
              <X size={18} />
            </button>
          </div>
          {online.loading && (
            <div className="player__panel-state">
              <LoaderCircle size={22} className="spin" />
              {t("player.subtitles.online.searching")}
            </div>
          )}
          {online.error && <div className="player__panel-state">{online.error}</div>}
          {online.items?.length === 0 && <div className="player__panel-state">{t("player.subtitles.online.none")}</div>}
          {online.items && online.items.length > 0 && (
            <>
              <div className="player__panel-languages">
                {[...new Set([...onlineSearched, ...online.items.map((item) => item.language)])].map((code) => {
                  const count = online.items?.filter((item) => item.language === code).length ?? 0;
                  const name = languageName(code, locale) || code;
                  return (
                    <button
                      key={code}
                      className={`chip ${code === onlineLanguage ? "is-active" : ""}`}
                      disabled={count === 0}
                      title={count === 0 ? t("player.subtitles.online.noneIn", { language: name }) : undefined}
                      onClick={() => setOnlineLanguage(code)}
                    >
                      <LanguageFlag code={languageCode(code) || code} />
                      {name.charAt(0).toLocaleUpperCase(locale) + name.slice(1)}
                      <small>{count}</small>
                    </button>
                  );
                })}
              </div>
              <div className="player__panel-list">
                {online.items
                  .filter((item) => item.language === onlineLanguage)
                  .map((item) => (
                    <button
                      key={item.fileId}
                      className={`player__panel-item ${(subtitleSlot === "second" ? secondary?.key : subtitleKey) === `online:${item.fileId}` ? "is-chosen" : ""}`}
                      onClick={() => void loadOnlineSubtitle(item)}
                    >
                      <span className="player__panel-release">{item.release || t("player.subtitles.online.unnamed")}</span>
                      <span className="player__panel-badges">
                        {item.hashMatch && <em className="is-match">{t("player.subtitles.online.hashMatch")}</em>}
                        {!item.hashMatch && item.sameRelease && <em className="is-match">{t("player.subtitles.online.sameRelease")}</em>}
                        {!item.hashMatch && item.rate === true && <em className="is-match">{t("player.subtitles.online.rate")}</em>}
                        {!item.hashMatch && item.rate === false && <em>{t("player.subtitles.online.otherRate", { fps: item.fps.toLocaleString(locale) })}</em>}
                        {item.parts > 1 && <em>{t("player.subtitles.online.parts")}</em>}
                        {item.hearingImpaired && <em>{t("player.subtitles.online.sdh")}</em>}
                        {item.machineTranslated && <em>{t("player.subtitles.online.machine")}</em>}
                        <small title={t("player.subtitles.online.downloads")}>↓ {item.downloads.toLocaleString(locale)}</small>
                      </span>
                    </button>
                  ))}
              </div>
            </>
          )}
        </div>
      )}

      {statsShown && (
        <StatsPanel
          usingMpv={usingMpv}
          videoRef={videoRef}
          videoCodec={media.tracks?.videoCodec ?? ""}
          torrent={torrent}
          fileProgress={downloaded}
          fileSize={source.size}
          onClose={() => setStatsShown(false)}
        />
      )}

      {slowShown && (
        <div className="player__notice player__notice--slow">
          <TriangleAlert size={16} />
          <span>{t("player.slow.text")}</span>
          {lighterSources.slice(0, 2).map((item) => (
            <button key={item.id} className="button button--small button--primary" onClick={() => switchSource(item)}>
              {t("player.slow.switch", { quality: item.quality })}
            </button>
          ))}
          {lighterSources.length === 0 &&
            otherReleases
              .filter((candidate) => candidate.health === "good")
              .slice(0, 1)
              .map((candidate) => (
                <button key={candidate.id} className="button button--small button--primary" disabled={releaseBusy !== null} onClick={() => void switchRelease(candidate)}>
                  {t("player.slow.release", { quality: candidate.resolution || candidate.quality || t("common.video"), seeds: candidate.seeds })}
                </button>
              ))}
          {lighterSources.length === 0 && !otherReleases.some((candidate) => candidate.health === "good") && lighterFilter && (
            <button className="button button--small button--primary" onClick={() => findLighter(lighterFilter)}>
              {t("player.slow.find", { quality: lighterFilter === "1080" ? "1080p" : "720p" })}
            </button>
          )}
          <button className="button button--small" onClick={() => setSlowDismissed(true)}>
            {t("player.hide")}
          </button>
        </div>
      )}

      {hotkeysShown && (
        <div className="player__panel player__hotkeys" role="dialog" aria-label={t("settings.hotkeys")}>
          <div className="player__hotkeys-head">
            <strong>{t("settings.hotkeys")}</strong>
            <button className="icon-button" aria-label={t("common.close")} onClick={() => setHotkeysShown(false)}>
              <X size={16} />
            </button>
          </div>
          <HotkeyList />
        </div>
      )}

      {upNextVisible && nextEpisode && (
        <div className="player__up-next">
          {nextEpisode.still && !settings.spoilerStills && <img src={imageUrl(nextEpisode.still, "w300") ?? undefined} alt="" draggable={false} />}
          <div className="player__up-next-body">
            <span>{t("player.upNext.title")}</span>
            <strong>
              {episodeText(nextEpisode.season, nextEpisode.episode)} · {nextEpisode.name}
            </strong>
            <div className="player__up-next-actions">
              <button className="button button--primary" onClick={playNext}>
                <SkipForward size={16} />
                {upNextLeft !== null ? t("player.upNext.in", { seconds: upNextLeft }) : t("player.next.watchNow")}
              </button>
              <button className="button" onClick={() => setUpNextDismissed(true)}>
                {t("player.upNext.stay")}
              </button>
            </div>
          </div>
        </div>
      )}

      {skippable && !failed && !(upNextVisible && skippable.kind === "credits") && (
        <div className={`player__skips ${skipShown ? "" : "is-faded"}`} aria-hidden={!skipShown}>
          <button className="player__skip" tabIndex={skipShown ? undefined : -1} onClick={() => skipSegment(skippable.end)}>
            <SkipForward size={16} />
            {t(skippable.sceneAfter ? "player.skip.toScene" : `player.skip.${skippable.kind}`)}
          </button>
          {skippable.kind === "credits" && skippable.sceneAfter && nextEpisode && (
            <button className="player__skip" tabIndex={skipShown ? undefined : -1} onClick={playNext}>
              <SkipForward size={16} />
              {t("player.next")}
            </button>
          )}
        </div>
      )}

      {episodesShown && session.season !== undefined && session.episode !== undefined && (
        <PlayerEpisodes
          titleId={session.title.id}
          seasons={titleDetails.data?.seasons ?? []}
          layout={playerLayout.data ?? null}
          current={{ season: session.season, episode: session.episode }}
          onPlay={playEpisode}
          onFind={findEpisode}
          onClose={() => setEpisodesShown(false)}
        />
      )}

      <div className="player__bottom">
        <SeekBar
          current={current}
          duration={duration}
          buffered={bufferedAhead}
          pieces={pieces}
          chapters={chapters}
          advancing={playing && !buffering && !ended && controlsShown}
          rate={rate}
          thumbnail={thumbnail}
          onSeek={seekTo}
          onHold={holdSeekBar}
        />
        <div className="player__controls">
          <button
            className="player__button player__button--main"
            aria-label={playing ? t("player.pause") : t("player.play")}
            title={`${playing ? t("player.pause") : t("player.play")} (${t("hotkeys.key.space")})`}
            onClick={togglePlay}
          >
            {playing ? <Pause size={22} fill="currentColor" /> : <Play size={22} fill="currentColor" />}
          </button>
          <button className="player__button" aria-label={t("player.seekBack")} onClick={() => seekBy(-seekStepSeconds)}>
            <RotateCcw size={19} />
          </button>
          <button className="player__button" aria-label={t("player.seekForward")} onClick={() => seekBy(seekStepSeconds)}>
            <RotateCw size={19} />
          </button>
          {session.episode !== undefined && (
            <button
              className="player__button"
              aria-label={t("player.previous")}
              title={previousEpisode ? `${t("player.previous.named", { name: previousEpisode.name })} (B)` : t("player.previous.none")}
              disabled={!previousEpisode}
              onClick={() => previousEpisode && playEpisode(previousEpisode)}
            >
              <SkipBack size={19} />
            </button>
          )}
          {session.episode !== undefined && (
            <button
              className="player__button"
              aria-label={t("player.next")}
              title={nextEpisode ? `${t("player.next.named", { name: nextEpisode.name })} (N)` : t("player.next.none")}
              disabled={!nextEpisode}
              onClick={playNext}
            >
              <SkipForward size={19} />
            </button>
          )}
          {session.episode !== undefined && (
            <button
              className={`player__button ${episodesShown ? "is-on" : ""}`}
              aria-label={t("player.episodes")}
              title={`${t("player.episodes")} (E)`}
              onClick={() => setEpisodesShown((value) => !value)}
            >
              <ListVideo size={19} />
            </button>
          )}
          <div className="player__volume">
            <button className="player__button" aria-label={t("player.sound")} title={`${t("player.sound")} (M)`} onClick={() => setMuted((value) => !value)}>
              <VolumeIcon size={19} />
            </button>
            <input
              type="range"
              min={0}
              max={volumeMax}
              step={0.01}
              value={muted ? 0 : volume}
              aria-label={t("player.volume")}
              title={`${Math.round((muted ? 0 : volume) * 100)}%`}
              className={volume > 1 && !muted ? "is-boosted" : ""}
              style={{ "--fill": `${((muted ? 0 : volume) / volumeMax) * 100}%`, "--unity": `${(1 / volumeMax) * 100}%` } as React.CSSProperties}
              onChange={(event) => {
                setMuted(false);
                setVolume(Number(event.target.value));
              }}
            />
          </div>
          <div className="player__time">
            {formatClock(current)} <span>/ {formatClock(duration)}</span>
          </div>

          <div className="player__spacer" />

          <button className={`player__button ${cues.length > 0 || (usingMpv && subtitleKey !== null) ? "is-on" : ""}`} aria-label={t("common.subtitles")} title={`${t("common.subtitles")} (C)`} data-menu-toggle onClick={() => { setSubtitleSlot("main"); setMenu(menu === "subtitles" ? null : "subtitles"); }}>
            <Captions size={20} />
          </button>
          <button
            className={`player__button ${settings.audioMode !== "off" ? "is-on" : ""}`}
            aria-label={t("player.audioTrack")}
            title={`${t("player.audioTrack")} (A)`}
            data-menu-toggle onClick={() => setMenu(menu === "audio" ? null : "audio")}
          >
            <AudioLines size={19} />
          </button>
          <button className={`player__button ${zoom !== 1 || aspect !== "auto" ? "is-on" : ""}`} aria-label={t("player.picture")} title={t("player.picture")} data-menu-toggle onClick={() => setMenu(menu === "picture" ? null : "picture")}>
            <Frame size={19} />
          </button>
          <PartyControlButton />
          <CastButton build={castJob} />
          <button className="player__button" aria-label={t("player.speed")} data-menu-toggle onClick={() => setMenu(menu === "speed" ? null : "speed")}>
            {sleepAt === null ? <Gauge size={19} /> : <Moon size={19} />}
            {rate !== 1 && <small>{rate}×</small>}
          </button>
          <button className="player__button player__button--quality" aria-label={t("player.quality")} data-menu-toggle onClick={() => setMenu(menu === "quality" ? null : "quality")}>
            <Settings2 size={19} />
            <small>{source.quality || t("common.video")}</small>
          </button>
          {isDesktop && (
            <button className="player__button player__button--mini" aria-label={mini ? t("player.mini.exit") : t("player.mini.enter")} title={mini ? t("player.mini.exit") : t("player.mini.enter")} onClick={toggleMini}>
              <PictureInPicture2 size={19} />
            </button>
          )}
          {/* On a tablet the player in a window of its own already fills the screen. */}
          {!(isAndroid && !onPage) && (
            <button
              className="player__button"
              aria-label={fullscreen ? t("player.fullscreen.exit") : t("player.fullscreen.enter")}
              title={`${fullscreen ? t("player.fullscreen.exit") : t("player.fullscreen.enter")} (F)`}
              onClick={toggleFullscreen}
            >
              {fullscreen ? <Minimize size={19} /> : <Maximize size={19} />}
            </button>
          )}
        </div>

        {menu === "quality" && (
          <div className="player__menu player__menu--wide">
            <h3>{t("player.quality")}</h3>
            {sources.map((item) => (
              <QualityOption
                key={item.id}
                source={item}
                active={item.id === source.id}
                resolution={item.id === source.id ? resolution : ""}
                release={releaseOf(item)}
                seeds={seedsOf(item)}
                series={session.season !== undefined}
                locale={locale}
                onPick={() => switchSource(item)}
              />
            ))}
            {usingMpv && animeTitle && (
              <>
                <h3>{t("player.upscale")}</h3>
                {upscaleLevels.map((level) => (
                  <button
                    key={level}
                    className="player__menu-item"
                    onClick={() => {
                      setUpscaleDropped(false);
                      settings.patch({ animeUpscale: level });
                    }}
                  >
                    {settings.animeUpscale === level ? <Check size={15} /> : <i />}
                    <span>{t(`settings.player.upscale.${level}`)}</span>
                  </button>
                ))}
                {settings.animeUpscale !== "off" && upscaleLevel === "off" && <p className="player__menu-note">{upscaleDropped ? t("player.upscale.droppedNote") : t("player.upscale.sharpNote")}</p>}
              </>
            )}
            {pickTarget && (
              <>
                <h3>{t("player.release.others")}</h3>
                <ReleaseList
                  entry={pickEntry}
                  releases={otherReleases}
                  busy={releaseBusy}
                  locale={locale}
                  series={session.season !== undefined}
                  onPick={(candidate) => void switchRelease(candidate)}
                />
                <button className="player__menu-item" onClick={() => findOther()}>
                  <i />
                  <span>{t("stage.pick.manual")}</span>
                </button>
              </>
            )}
            {externalPlayer && (
              <button className="player__menu-item" onClick={() => void openExternally()}>
                <ExternalLink size={15} />
                <span>{t("player.openIn", { player: externalPlayer })}</span>
              </button>
            )}
          </div>
        )}
        {menu === "audio" && (
          <div className="player__menu player__menu--wide">
            <h3>{t("player.audioTrack")}</h3>
            {media.tracks && media.tracks.audio.length > 0 ? (
              <>
                {soundRows().map((row) => (
                  <TrackRow
                    key={row.key}
                    lead={<LanguageFlag code={row.voice.code} />}
                    name={row.name}
                    note={[voicedBy(row.voice), row.origin].filter(Boolean).join(" · ")}
                    title={row.title}
                    on={row.on}
                    busy={row.busy}
                    disabled={!row.ready && audioBusy !== null}
                    trailing={
                      <>
                        {(row.codec || row.layout) && (
                          <span className={`track__format ${row.lossless ? "is-lossless" : ""}`} title={[row.codecFull, row.layout].filter(Boolean).join(" · ")}>
                            {row.layout && <b>{row.layout}</b>}
                            {row.codec}
                          </span>
                        )}
                        {!row.ready && !row.busy && (
                          <span className="track__get" title={t("player.track.getHint")}>
                            {row.health && <i className={`health health--${row.health}`} />}
                            <Download size={13} />
                            {t("player.track.get")}
                          </span>
                        )}
                      </>
                    }
                    onClick={row.pick}
                  />
                ))}
                {usingMpv && pickTarget && (!pickEntry || pickEntry.status === "searching") && (
                  <div className="player__menu-note">
                    <LoaderCircle size={14} className="spin" />
                    {t("player.voice.searching")}
                  </div>
                )}
                {usingMpv && (looseAudioFiles.length > 0 || otherReleases.length > 0) && <div className="player__menu-note">{t("player.voice.borrowNote")}</div>}
              </>
            ) : (
              audio.options.map((option) => (
                <TrackRow key={option.index} lead={<AudioLines size={16} />} name={option.label} on={option.index === audio.selected} onClick={() => selectAudio(option.index)} />
              ))
            )}
            <h3>{t("player.audio.mode")}</h3>
            <div className="player__menu-row player__menu-row--wrap">
              {(["off", "night", "level", "dialogue"] as const).map((mode) => (
                <button
                  key={mode}
                  className={`chip ${settings.audioMode === mode ? "is-active" : ""}`}
                  title={t(`player.audio.mode.${mode}.note`)}
                  disabled={usingMpv && filtersBroken && mode !== "off"}
                  onClick={() => settings.patch({ audioMode: mode })}
                >
                  {t(`player.audio.mode.${mode}`)}
                </button>
              ))}
            </div>
            {usingMpv && filtersBroken && <div className="player__menu-note">{t("player.audio.mode.unsupported")}</div>}
            {media.tracks && audioTrack !== null && (
              <>
              <h3>{t("player.delay.audio")}</h3>
              <div className="player__menu-row player__delay">
                <button className="chip" aria-label={t("player.delay.earlier")} title={t("player.delay.earlier")} onClick={() => shiftAudio(-delayStepSeconds)}>
                  −
                </button>
                <span>{formatDelay(audioDelay)}</span>
                <button className="chip" aria-label={t("player.delay.later")} title={t("player.delay.later")} onClick={() => shiftAudio(delayStepSeconds)}>
                  +
                </button>
                {audioDelay !== 0 && (
                  <button className="chip" onClick={() => shiftAudio(0)}>
                    {t("player.delay.reset")}
                  </button>
                )}
              </div>
              </>
            )}
          </div>
        )}
        {menu === "picture" && (
          <div className="player__menu">
            <h3>{t("player.picture.zoom")}</h3>
            <div className="player__menu-row player__delay">
              <button className="chip" aria-label={t("player.picture.zoomOut")} title={`${t("player.picture.zoomOut")} (−)`} disabled={zoom <= zoomMin} onClick={() => changeZoom(-zoomStep)}>
                <ZoomOut size={14} />
              </button>
              <span>{Math.round(zoom * 100)}%</span>
              <button className="chip" aria-label={t("player.picture.zoomIn")} title={`${t("player.picture.zoomIn")} (+)`} disabled={zoom >= zoomMax} onClick={() => changeZoom(zoomStep)}>
                <ZoomIn size={14} />
              </button>
            </div>
            <h3>{withoutKey(t("player.picture.aspect"))}</h3>
            <div className="player__menu-row player__menu-row--wrap">
              {aspectChoices.map((choice) => (
                <button key={choice} className={`chip ${aspect === choice ? "is-active" : ""}`} onClick={() => setAspect(choice)}>
                  {choice === "auto" ? t("player.picture.aspectOriginal") : choice}
                </button>
              ))}
            </div>
            {isDesktop && (
              <button className="player__menu-item" onClick={() => void takeScreenshot()}>
                <Camera size={15} />
                <span>{t("player.screenshot")}</span>
                {!isAndroid && <small>P</small>}
              </button>
            )}
            <button className="player__menu-item" onClick={() => setStatsShown((value) => !value)}>
              {statsShown ? <Check size={15} /> : <i />}
              <span>{t("player.stats.title")}</span>
              {!isAndroid && <small>D</small>}
            </button>
            {chapters.length > 1 && (
              <div className="player__menu-row">
                <button className="chip" onClick={() => jumpChapter(-1)}>
                  {withoutKey(t("player.chapter.previous"))}
                </button>
                <button className="chip" onClick={() => jumpChapter(1)}>
                  {withoutKey(t("player.chapter.next"))}
                </button>
              </div>
            )}
            <button className="player__menu-item player__menu-item--reset" disabled={zoom === 1 && aspect === "auto" && rate === 1} onClick={resetPicture}>
              <RotateCcw size={15} />
              <span>{t("player.picture.reset")}</span>
              {!isAndroid && <small>R</small>}
            </button>
          </div>
        )}
        {menu === "speed" && (
          <div className="player__menu">
            <h3>{t("player.speed")}</h3>
            <div className="player__menu-row player__menu-row--wrap">
              {playbackRates.map((value) => (
                <button key={value} className={`chip ${value === rate ? "is-active" : ""}`} aria-pressed={value === rate} onClick={() => selectRate(value)}>
                  {value === 1 ? t("player.speed.normal") : `${value}×`}
                </button>
              ))}
            </div>
            <h3>{typeof sleepAt === "number" ? t("player.sleep.left", { minutes: Math.max(1, Math.ceil((sleepAt - Date.now()) / 60_000)) }) : t("player.sleep")}</h3>
            <div className="player__menu-row player__menu-row--wrap">
              <button className={`chip ${sleepAt === null ? "is-active" : ""}`} onClick={() => setSleepAt(null)}>
                {t("player.sleep.off")}
              </button>
              {sleepMinutes.map((minutes) => (
                <button
                  key={minutes}
                  className="chip"
                  onClick={() => {
                    setSleepAt(Date.now() + minutes * 60_000);
                    showHint(t("player.sleep.set", { minutes }));
                    setMenu(null);
                  }}
                >
                  {t("player.sleep.minutes", { minutes })}
                </button>
              ))}
              <button className={`chip ${sleepAt === "end" ? "is-active" : ""}`} onClick={() => setSleepAt("end")}>
                {t(session.episode === undefined ? "player.sleep.film" : "player.sleep.episode")}
              </button>
            </div>
          </div>
        )}
        {menu === "subtitles" && (
          <div className="player__menu player__menu--wide">
            <div className="player__menu-tabs" role="tablist" aria-label={t("common.subtitles")}>
              {(["main", "second"] as const).map((slot) => (
                <button key={slot} role="tab" aria-selected={subtitleSlot === slot} className={subtitleSlot === slot ? "is-active" : ""} onClick={() => setSubtitleSlot(slot)}>
                  {t(slot === "main" ? "common.subtitles" : "player.subtitles.secondary")}
                  {slot === "second" && secondary !== null && <i aria-hidden="true" />}
                </button>
              ))}
            </div>
            <TrackRow lead={<CaptionsOff size={17} />} name={t("player.subtitles.off")} on={shownKey === null} onClick={onSecond ? clearSecondary : disableSubtitles} />
            {(media.tracks?.subtitles ?? []).filter(onSecond ? (track) => track.isText : showable).map((track) => {
              const face = subtitleFace(track, locale);
              return (
                <TrackRow
                  key={`embedded:${track.index}`}
                  lead={<LanguageFlag code={face.code} />}
                  name={face.name}
                  note={face.note}
                  title={track.title}
                  on={shownKey === `embedded:${track.index}`}
                  onClick={() => (onSecond ? chooseSecondaryEmbedded(track) : selectEmbeddedSubtitle(track, true))}
                />
              );
            })}
            {subtitleOptions.map((option) => {
              const face = subtitleFileFace(option, option.file.path, videoPath, locale);
              return (
                <TrackRow
                  key={option.key}
                  lead={<LanguageFlag code={face.code} />}
                  name={face.name}
                  note={face.note}
                  title={baseName(option.file.path)}
                  on={shownKey === option.key}
                  onClick={() => void loadTorrentSubtitle(option, true, subtitleSlot)}
                />
              );
            })}
            {shownKey !== null && (shownKey.startsWith("disk:") || shownKey.startsWith("online:")) && (
              <TrackRow
                lead={<FileText size={16} />}
                name={onSecond ? (secondary?.label ?? "") : subtitleLabel}
                note={t(shownKey.startsWith("disk:") ? "player.track.fromDisk" : "player.track.fromInternet")}
                on
              />
            )}
            <TrackRow lead={<FolderOpen size={16} />} name={t("player.subtitles.loadFile")} onClick={() => void loadSubtitleFromDisk()} />
            {onlineSubtitlesKey && (
              <TrackRow
                lead={<Globe size={17} />}
                name={t("player.subtitles.online")}
                note={t("player.subtitles.online.note")}
                accent
                onClick={() => void findOnlineSubtitles()}
              />
            )}
            {shownKey !== null && (
              <>
                <h3>{t("player.delay.subtitles")}</h3>
                <div className="player__menu-row player__delay">
                  <button className="chip" aria-label={t("player.delay.leapEarlier")} title={t("player.delay.leapEarlier")} onClick={() => shiftSubtitles(-delayLeapSeconds, subtitleSlot)}>
                    −1
                  </button>
                  <button className="chip" aria-label={t("player.delay.earlier")} title={t("player.delay.earlier")} onClick={() => shiftSubtitles(-delayStepSeconds, subtitleSlot)}>
                    −
                  </button>
                  <span>{formatDelay(shownDelay)}</span>
                  <button className="chip" aria-label={t("player.delay.later")} title={t("player.delay.later")} onClick={() => shiftSubtitles(delayStepSeconds, subtitleSlot)}>
                    +
                  </button>
                  <button className="chip" aria-label={t("player.delay.leapLater")} title={t("player.delay.leapLater")} onClick={() => shiftSubtitles(delayLeapSeconds, subtitleSlot)}>
                    +1
                  </button>
                  {shownDelay !== 0 && (
                    <button className="chip" onClick={() => shiftSubtitles(0, subtitleSlot)}>
                      {t("player.delay.reset")}
                    </button>
                  )}
                </div>
                {shownOutside && (
                  <>
                    <TrackRow
                      lead={syncs[subtitleSlot].state === "listening" ? <LoaderCircle size={16} className="spin" /> : <AudioLines size={16} />}
                      name={t("player.sync.run")}
                      note={t(
                        syncs[subtitleSlot].state === "listening"
                          ? "player.sync.listening"
                          : isAsWritten(shownOutside.timing)
                            ? "player.sync.note"
                            : shownOutside.timing.scale === 1
                              ? "player.sync.moved"
                              : "player.sync.movedSpeed",
                      )}
                      onClick={syncs[subtitleSlot].run}
                    />
                    <TrackRow
                      lead={<Ear size={16} />}
                      name={t("player.align.title")}
                      note={t("player.align.note")}
                      onClick={() => {
                        setMenu(null);
                        setAligner(subtitleSlot);
                      }}
                    />
                    {!isAsWritten(shownOutside.timing) && (
                      <TrackRow lead={<RotateCcw size={16} />} name={t("player.sync.reset")} onClick={() => retime(asWritten, subtitleSlot)} />
                    )}
                  </>
                )}
              </>
            )}
            {secondary !== null && (
              <TrackRow
                lead={<Rows2 size={16} />}
                name={t("player.dual.title")}
                note={t("player.dual.note")}
                accent
                onClick={() => {
                  setMenu(null);
                  setEditorShown(true);
                }}
              />
            )}
            {!onSecond && (
              <>
            <h3>{t("player.subtitles.look")}</h3>
            <div className="player__menu-row player__menu-row--wrap">
              {(["outline", "shadow", "box"] as const).map((background) => (
                <button
                  key={background}
                  className={`chip ${settings.subtitleBackground === background ? "is-active" : ""}`}
                  onClick={() => settings.patch({ subtitleBackground: background })}
                >
                  {t(`player.subtitles.background.${background}`)}
                </button>
              ))}
              {(Object.keys(subtitleColors) as SubtitleColor[]).map((color) => (
                <button
                  key={color}
                  className={`chip chip--swatch ${settings.subtitleColor === color ? "is-active" : ""}`}
                  aria-label={t(`player.subtitles.color.${color}`)}
                  title={t(`player.subtitles.color.${color}`)}
                  style={{ "--swatch": subtitleColors[color] } as React.CSSProperties}
                  onClick={() => settings.patch({ subtitleColor: color })}
                />
              ))}
            </div>
            <h3>{t("player.subtitles.size")}</h3>
            <div className="player__menu-row">
              {subtitleScales.map((scale) => (
                <button
                  key={scale.value}
                  className={`chip ${settings.subtitleScale === scale.value ? "is-active" : ""}`}
                  onClick={() => settings.patch({ subtitleScale: scale.value })}
                >
                  {t(scale.label)}
                </button>
              ))}
            </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function QualityOption({
  source,
  active,
  resolution,
  release,
  seeds,
  series,
  locale,
  onPick,
}: {
  source: Source;
  active: boolean;
  resolution: string;
  release: PickCandidate | undefined;
  seeds: number | null;
  series: boolean;
  locale: string;
  onPick: () => void;
}) {
  const progress = useTorrents((state) => fileProgress(state.byHash[source.infoHash], source.fileIndex));
  const peers = useTorrents((state) => {
    const torrent = state.byHash[source.infoHash];
    return torrent?.state === "live" ? torrent.peers : null;
  });
  const { t, tn } = useT();
  const kind = source.tags.join(" ");
  const badge = pictureBadge(source.quality, kind);
  const origin = sourceName(source.tags.filter((tag) => !pictureMarks.includes(tag)).join(" "));
  const loaded = progress >= 1 ? t("common.downloaded") : t("release.loaded", { percent: Math.floor(progress * 100) });
  const connected = peers !== null ? t("release.connected", { count: peers }) : "";
  const size = series ? t("release.perEpisode", { size: formatBytes(source.size) }) : formatBytes(source.size);
  return (
    <button className={`release-row ${active ? "is-on" : ""}`} title={source.torrentName} onClick={onPick}>
      <span className={`release-row__badge release-row__badge--${badge.tone}`}>{badge.label}</span>
      <span className="release-row__body">
        <span className="release-row__head">
          <strong title={origin.note}>{origin.name || t("common.video")}</strong>
          {source.tags
            .filter((tag) => pictureMarks.includes(tag))
            .map((mark) => (
              <em key={mark}>{mark}</em>
            ))}
          <span className="release-row__size">{[size, resolution].filter(Boolean).join(" · ")}</span>
        </span>
        <ReleaseVoices voices={release?.voiceTracks ?? []} locale={locale} />
        <span className="release-row__state">
          {active && <Check size={13} />}
          {[active ? t("release.now") : "", loaded, seeds !== null ? connected : ""].filter(Boolean).join(" · ")}
        </span>
      </span>
      {seeds !== null ? (
        <span className={`release-row__seeds release-row__seeds--${healthOf(seeds)}`} title={tn("stage.pick.seeds", seeds)}>
          <span>
            <ArrowUp size={13} />
            {seeds.toLocaleString(locale)}
          </span>
          <small>{t("release.seeds.label")}</small>
        </span>
      ) : peers !== null ? (
        <span className="release-row__seeds release-row__seeds--live" title={t("release.connected.note")}>
          <span>
            <Users size={13} />
            {peers.toLocaleString(locale)}
          </span>
          <small>{t("release.connected.label")}</small>
        </span>
      ) : (
        <span className="release-row__seeds" />
      )}
    </button>
  );
}

export function Player() {
  const session = useUi((state) => state.player);
  const onPage = useSettings((state) => state.playerPlacement === "page");
  const placementState = usePlayerPlacement();
  const navigate = useNavigate();
  const location = useLocation();
  const titleKey = session ? `${session.title.type}:${session.title.id}` : "";
  const placement = session ? placementFor(placementState, titleKey, onPage) : "full";
  const host = usePlayerHost(session !== null, placement);
  const titlePath = session ? `/title/${session.title.type}/${session.title.id}` : "";
  const season = session?.season;

  const toTitle = useCallback(() => {
    if (!titlePath) return;
    if (!onPage && location.pathname !== titlePath) navigate(season !== undefined ? `${titlePath}?s=${season}` : titlePath);
    usePlayerPlacement.getState().requestFocus();
  }, [titlePath, season, location.pathname, navigate, onPage]);

  const focusRequest = placementState.focusRequest;
  useEffect(() => {
    if (!titleKey || focusRequest === 0 || !onPage) return;
    if (location.pathname !== titlePath) navigate(season !== undefined ? `${titlePath}?s=${season}` : titlePath);
  }, [focusRequest]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!titleKey) {
      usePlayerPlacement.getState().setExpanded(false);
      return;
    }
    if (onPage && location.pathname !== titlePath) navigate(season !== undefined ? `${titlePath}?s=${season}` : titlePath);
  }, [titleKey]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!session) return null;
  return createPortal(<PlayerView key={session.unitKey} session={session} placement={placement} onReturn={toTitle} />, host);
}
