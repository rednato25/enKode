import { REPOSITORY_URL } from "./appInfo";
import { normalizeActionLog } from "./logText";

export interface SystemInfo {
  os: string;
  cpu: string;
  memoryGb: number;
  home: string;
  user: string;
  host: string;
}

/** What must not leave this PC. */
export interface Privacy {
  home: string;
  user: string;
  host: string;
  workDir: string;
  toolsDir: string;
  /** API keys. */
  secrets: string[];
  /** The user's release groups. */
  groups: string[];
  /** Names of each film: folder, title, source file. */
  films: string[][];
  /** Films and files get neutral names too. */
  hideNames: boolean;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Any separator, also doubled as in JSON. */
const pathPattern = (path: string) => escape(path.replace(/[\\/]+$/, "")).replace(/(?:\\\\|\/)+/g, "[\\\\/]+");
/** A name with any of the usual separators between its words. */
const namePattern = (name: string) => name.trim().split(/[\s._]+/).map(escape).join("[\\s._]+");

const MEDIA = "mkv|mp4|m2ts|mts|ts|avi|mka|flac|eac3|ec3|ac3|dts|thd|aac|m4a|wav|srt|ass|ssa|sup|vtt|264|hevc";

/** Takes names, places and keys out of a text that will be public. */
export function sanitize(text: string, privacy: Privacy): string {
  let out = text;
  const swap = (pattern: string, flags: string, by: string) => {
    out = out.replace(new RegExp(pattern, flags), by);
  };
  for (const secret of privacy.secrets) if (secret.trim().length >= 6) swap(escape(secret.trim()), "g", "<key>");
  out = out
    .replace(/\b(https?|ftp):\/\/(?:[^\s/@"'<>]+@)?([^\s/"'<>:]+)[^\s"'<>)\]]*/gi, "$1://$2/…")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "<email>")
    .replace(/\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/g, "<address>")
    .replace(/\b[a-f0-9]{32,}\b/gi, "<id>");
  // The longest first: a work folder can lie in the home folder.
  const places = [
    [privacy.workDir, "<work>"],
    [privacy.toolsDir, "<tools>"],
    [privacy.home, "<home>"],
  ].filter(([path]) => path.trim().length > 3);
  places.sort((left, right) => right[0].length - left[0].length);
  for (const [path, by] of places) swap(`${pathPattern(path)}(?=[\\\\/"'\\s:;,)\\]]|$)`, "gi", by);
  out = out
    .replace(/(?<![\w<])[A-Za-z]:[\\/]+(?:[^\\/:*?"<>|\r\n]+[\\/]+)*/g, "<path>\\")
    .replace(/(?<![\w:\\])\\\\+[^\\/:*?"<>|\s]+\\+(?:[^\\/:*?"<>|\r\n]+[\\/]+)*/g, "<path>\\")
    .replace(/(^|[\s"'=(])\/(?:[^/\s"':*?<>|]+\/)+/gm, "$1<path>/");
  if (privacy.hideNames) {
    privacy.films.forEach((names, index) => {
      const known = [...new Set(names.map((name) => name.trim()).filter((name) => name.length >= 4))];
      known.sort((left, right) => right.length - left.length);
      for (const name of known) swap(`(?<![\\p{L}\\p{N}])${namePattern(name)}(?![\\p{L}\\p{N}])`, "giu", `Film-${index + 1}`);
    });
    // Releases of films that are not in the list: a year, then a resolution. With dots, or as a file with spaces.
    out = out.replace(
      new RegExp(`[^\\s\\\\/"'<>|:]+[._](?:19|20)\\d{2}[._][^\\s\\\\/"'<>|:]*?\\d{3,4}[pi]\\b[^\\s\\\\/"'<>|:,]*?(\\.(?:${MEDIA}))?(?=[\\s\\\\/"'<>|:,)]|$)`, "gi"),
      "<release>$1",
    );
    out = out.replace(
      new RegExp(`(?<=^|: | {2}|\\+ )[^\\\\/:*?"<>|\\r\\n+]*\\b(?:19|20)\\d{2}\\b[^\\\\/:*?"<>|\\r\\n+]*?(\\.(?:${MEDIA}))(?![\\w])`, "gim"),
      "<release>$1",
    );
    // "Some film.fr-acc.srt": the end says what went wrong, the rest is a name.
    out = out.replace(
      new RegExp(`(?<=[\\\\/"])[^\\\\/:*?"<>|\\r\\n]+?((?:\\.[\\w-]{2,12})?\\.(?:${MEDIA}))(?![\\w])`, "gi"),
      (whole: string, end: string) => (/^(?:video|sample_\d+|crf_[\w.]+|\d{2})\.\w+$/i.test(whole) ? whole : `<file>${end}`),
    );
  }
  for (const group of privacy.groups) if (group.length >= 3) swap(`(?<![\\p{L}\\p{N}])${escape(group)}(?=v?\\d?(?![\\p{L}\\p{N}]))`, "gu", "GROUP");
  // The PC first: its name often starts with that of the user.
  for (const [word, by] of [[privacy.host, "<pc>"], [privacy.user, "<user>"]]) {
    if (word.trim().length >= 3) swap(`(?<![\\p{L}\\p{N}])${escape(word.trim())}(?![\\p{L}\\p{N}])`, "giu", by);
  }
  return out;
}

export interface ReportSubject {
  label: string;
  reason?: string | null;
  exitCode?: string | null;
  logPath?: string | null;
}

export interface ReportInput {
  description: string;
  subject: ReportSubject | null;
  log: string;
  app: string;
  engine: string;
  engineIssues: string[];
  system: SystemInfo | null;
  /** Codec, source and settings of the film, without its name. */
  film: string[];
  tools: string[];
}

export const LOG_LINES = 150;

/** The whole report. Every part goes through sanitize, also what the user wrote. */
export function buildReport(input: ReportInput, privacy: Privacy): string {
  const { subject, system } = input;
  const lines = normalizeActionLog(input.log).split("\n").slice(-LOG_LINES).join("\n").trim();
  const facts = [
    `enKode ${input.app}, engine ${input.engine}`,
    system && `${system.os}, ${system.cpu}, ${system.memoryGb} GB`,
    ...input.engineIssues.map((issue) => `Engine: ${issue}`),
    ...input.film,
    ...input.tools,
  ].filter(Boolean);
  const text = [
    "### What happened",
    input.description.trim() || "(not described)",
    subject &&
      `### Job\n${[subject.label, subject.reason, subject.exitCode && `exit code ${subject.exitCode}`].filter(Boolean).join("\n")}`,
    `### System\n${facts.map((fact) => `- ${fact}`).join("\n")}`,
    lines && `### Log, last lines\n\`\`\`text\n${lines.replace(/```/g, "'''")}\n\`\`\``,
  ]
    .filter(Boolean)
    .join("\n\n");
  return sanitize(text, privacy);
}

/** Room for an address that every browser takes. */
const MAX_URL = 6000;

/** A new issue with the report in it, or with its first part when it is too long. */
export function issueUrl(title: string, report: string): string {
  const base = `${REPOSITORY_URL}/issues/new?title=${encodeURIComponent(title)}&body=`;
  const whole = encodeURIComponent(report);
  if (base.length + whole.length <= MAX_URL) return base + whole;
  const short = report.split("\n\n### Log, last lines")[0];
  const note = "\n\n### Log\nThe whole report is on your clipboard. Paste it here with Ctrl+V.";
  let kept = short;
  while (base.length + encodeURIComponent(kept + note).length > MAX_URL) kept = kept.slice(0, Math.floor(kept.length * 0.9));
  return base + encodeURIComponent(kept + note);
}