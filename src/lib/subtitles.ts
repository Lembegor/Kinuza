import { currentLocale, t, type MessageKey } from "./i18n";

export interface Cue {
  start: number;
  end: number;
  text: string;
}

/** What subtitles of a language were saved in before UTF-8. */
const oldEncodings: Record<string, string> = {
  pl: "windows-1250", cs: "windows-1250", sk: "windows-1250", hu: "windows-1250", sl: "windows-1250", hr: "windows-1250", ro: "windows-1250",
  en: "windows-1252", de: "windows-1252", fr: "windows-1252", es: "windows-1252", it: "windows-1252", pt: "windows-1252", nl: "windows-1252",
  sv: "windows-1252", no: "windows-1252", da: "windows-1252", fi: "windows-1252", el: "windows-1253", tr: "windows-1254", he: "windows-1255", ar: "windows-1256",
};

export function decodeSubtitleBytes(bytes: ArrayBuffer, language = ""): string {
  const head = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
  if (head[0] === 0xff && head[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (head[0] === 0xfe && head[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder(oldEncodings[language] ?? "windows-1251").decode(bytes);
  }
}

function parseTimestamp(value: string): number {
  const match = /(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})/.exec(value.trim());
  if (!match) return Number.NaN;
  const [, hours = "0", minutes, seconds, fraction] = match;
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds) + Number(fraction.padEnd(3, "0")) / 1000;
}

function stripMarkup(text: string): string {
  return text
    .replace(/\{[^}]*\}/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\\[Nn]/g, "\n")
    .replace(/\\h/g, " ")
    .trim();
}

function parseSrtOrVtt(content: string): Cue[] {
  const cues: Cue[] = [];
  const blocks = content.replace(/\r/g, "").split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split("\n");
    const timingIndex = lines.findIndex((line) => line.includes("-->"));
    if (timingIndex < 0) continue;
    const [startText, endText] = lines[timingIndex].split("-->");
    const start = parseTimestamp(startText);
    const end = parseTimestamp(endText);
    const text = stripMarkup(lines.slice(timingIndex + 1).join("\n"));
    if (Number.isFinite(start) && Number.isFinite(end) && text) cues.push({ start, end, text });
  }
  return cues;
}

function parseAss(content: string): Cue[] {
  const cues: Cue[] = [];
  let fields: string[] = [];
  let inEvents = false;
  for (const line of content.replace(/\r/g, "").split("\n")) {
    if (line.startsWith("[")) {
      inEvents = /^\[events\]/i.test(line);
      continue;
    }
    if (!inEvents) continue;
    if (line.startsWith("Format:")) {
      fields = line.slice(7).split(",").map((field) => field.trim().toLowerCase());
      continue;
    }
    if (!line.startsWith("Dialogue:") || fields.length === 0) continue;

    const values = line.slice(9).split(",");
    const head = values.slice(0, fields.length - 1);
    const text = stripMarkup(values.slice(fields.length - 1).join(","));
    const start = parseTimestamp(head[fields.indexOf("start")] ?? "");
    const end = parseTimestamp(head[fields.indexOf("end")] ?? "");
    if (Number.isFinite(start) && Number.isFinite(end) && text) cues.push({ start, end, text });
  }
  return cues;
}

export function parseSubtitles(content: string): Cue[] {
  const cues = /^\[script info\]/im.test(content) ? parseAss(content) : parseSrtOrVtt(content);
  return cues.sort((a, b) => a.start - b.start);
}

export function activeCueText(cues: Cue[], time: number): string {
  const lines = cues.filter((cue) => time >= cue.start && time <= cue.end).map((cue) => cue.text);
  return [...new Set(lines)].join("\n");
}

const languageNamesByLocale = new Map<string, Intl.DisplayNames>();

function languageNames(): Intl.DisplayNames {
  const locale = currentLocale();
  let names = languageNamesByLocale.get(locale);
  if (!names) {
    names = new Intl.DisplayNames([locale], { type: "language", fallback: "none" });
    languageNamesByLocale.set(locale, names);
  }
  return names;
}

const languageAliases: Record<string, string> = {
  rus: "ru", russian: "ru", eng: "en", english: "en", ukr: "uk", ukrainian: "uk",
  ger: "de", deu: "de", german: "de", fre: "fr", fra: "fr", french: "fr",
  spa: "es", spanish: "es", ita: "it", italian: "it", por: "pt", portuguese: "pt",
  pol: "pl", polish: "pl", dut: "nl", nld: "nl", dutch: "nl", jpn: "ja", jap: "ja", japanese: "ja",
  chi: "zh", zho: "zh", chinese: "zh", kor: "ko", korean: "ko", tur: "tr", turkish: "tr",
  cze: "cs", ces: "cs", czech: "cs", gre: "el", ell: "el", greek: "el", rum: "ro", ron: "ro",
  swe: "sv", swedish: "sv", fin: "fi", finnish: "fi", nor: "no", norwegian: "no", dan: "da", danish: "da",
  hun: "hu", hungarian: "hu", ara: "ar", arabic: "ar", heb: "he", hebrew: "he",
};

const subtitleFlags: Record<string, MessageKey> = {
  forced: "player.subtitles.signsOnly",
  signs: "player.subtitles.signsOnly",
  sdh: "player.subtitles.sdh",
  cc: "player.subtitles.sdh",
  full: "player.subtitles.full",
};

const preferredLanguages = ["ru", "en"];
const tailTokenCount = 2;

export interface SubtitleLabel {
  label: string;
  detail: string;
  languageCode: string | null;
}

function toLanguageCode(token: string): string | null {
  if (languageAliases[token]) return languageAliases[token];
  if (!/^[a-z]{2,3}$/.test(token)) return null;
  try {
    return languageNames().of(token) ? token : null;
  } catch {
    return null;
  }
}

export function describeSubtitleFile(fileName: string, videoFileName: string): SubtitleLabel {
  const extension = fileName.split(".").pop() ?? "";
  const stem = fileName.slice(0, fileName.length - extension.length - 1);
  const videoStem = videoFileName.replace(/\.[^.]+$/, "");

  const sharesVideoName = stem.toLowerCase().startsWith(videoStem.toLowerCase());
  const rest = sharesVideoName ? stem.slice(videoStem.length) : stem;
  const allTokens = rest.toLowerCase().split(/[^a-zа-яё0-9]+/i).filter(Boolean);
  const tokens = sharesVideoName ? allTokens : allTokens.slice(-tailTokenCount);

  let languageCode: string | null = null;
  const flags: MessageKey[] = [];
  for (const token of tokens) {
    if (subtitleFlags[token]) flags.push(subtitleFlags[token]);
    else languageCode ??= toLanguageCode(token);
  }

  const name = languageCode ? languageNames().of(languageCode) : undefined;
  return {
    label: name ? name.charAt(0).toUpperCase() + name.slice(1) : stem,
    detail: [...[...new Set(flags)].map((flag) => t(flag)), extension.toUpperCase()].join(" · "),
    languageCode: name ? languageCode : null,
  };
}

function languageOrder(label: SubtitleLabel): number {
  if (!label.languageCode) return preferredLanguages.length + 1;
  const index = preferredLanguages.indexOf(label.languageCode);
  return index >= 0 ? index : preferredLanguages.length;
}

export function compareSubtitleLabels(a: SubtitleLabel, b: SubtitleLabel): number {
  return languageOrder(a) - languageOrder(b) || a.label.localeCompare(b.label, currentLocale());
}
