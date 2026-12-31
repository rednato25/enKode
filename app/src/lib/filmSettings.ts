import type { Film } from "../data/types";
import { predictRate, rateDoubt, savedRate } from "./batch";
import { predictCrf } from "./crfModel";
import { hdrSummary } from "./hdrInfo";
import { planFields } from "./plan";
import { formatDecimal, formatDuration, formatKbps, formatSize } from "./units";
import { TUNE_KEYS, tuneApplicable } from "./videoForm";

export interface FilmSetting {
  label: string;
  value: string;
  /** What the plan said when the film was created, only where it differs. */
  planned?: string;
  /** Where the value comes from, in a few words. */
  why?: string;
}

const CROP_FROM: Record<string, string> = {
  auto: "crop measured on the picture",
  L5: "crop from the Dolby Vision metadata, not measured",
  manual: "crop set by hand",
  copy: "crop copied from another film",
};

/** "crop 240 left and right, 22 top, 24 bottom" */
function cropText([left, right, top, bottom]: number[]): string {
  const pair = (a: number, b: number, one: string, other: string) =>
    a === b ? (a ? [`${a} ${one} and ${other}`] : []) : [a && `${a} ${one}`, b && `${b} ${other}`].filter(Boolean);
  return `crop ${[...pair(left, right, "left", "right"), ...pair(top, bottom, "top", "bottom")].join(", ")}`;
}

/** Why this CRF, when the tests can say it. */
function rateWhy(film: Film): string | undefined {
  const model = film.crfModel;
  if (film.encodeRc === "2pass" || !model || film.encodeCrf == null) return undefined;
  const share = predictCrf(model, film.encodeCrf).pctOfSource;
  const from = rateDoubt(film) ? "not chosen after the tests yet" : model.recommended === film.encodeCrf ? "the starting point of the tests" : "your choice after the tests";
  return `${from}${share ? `, about ${Math.round(share)}% of the source` : ""}`;
}

/** "aq 3/0.8, psy 1.0:0.0, ip/pb 1.3/1.2, bf/ref 8/4", the way plan.txt writes it. */
function tuneText(film: Film): string {
  const tune = film.videoConfig?.tune ?? {};
  const value = (key: string) => String(tune[key] ?? "?");
  if (!TUNE_KEYS.some((key) => tune[key] !== undefined)) return "";
  const psy = tuneApplicable("psy-rdoq", film.codec) ? `${value("psy-rd")}/${value("psy-rdoq")}` : value("psy-rd");
  return [
    `aq ${value("aq-mode")}/${value("aq-strength")}`,
    `psy ${psy}`,
    `ip/pb ${value("ipratio")}/${value("pbratio")}`,
    `bf/ref ${value("bframes")}/${value("ref")}`,
  ].join(", ");
}

/** The same settings written differently: "1.0" and "1", spacing, separators. */
function comparable(text: string): string {
  return text.toLowerCase().replace(/[·,\s]+/g, " ").replace(/\d+(\.\d+)?/g, (number) => String(Number(number))).trim();
}

/** Only the parts of the planned tune that changed. */
function tuneRow(value: string, planned: string): FilmSetting {
  const now = new Set(value.split(", ").map(comparable));
  // The plan writes "psy 1.0:0.0/-" for x264, which has no psy-rdoq.
  const changed = planned
    .replace(/\/-/g, "")
    .split(", ")
    .filter((part) => part && !now.has(comparable(part)));
  return changed.length ? { label: "Tune", value, planned: changed.join(", ") } : { label: "Tune", value };
}

export function rateText(film: Pick<Film, "encodeRc" | "encodeCrf" | "encodeBitrate">): string {
  if (film.encodeRc === "2pass") {
    return film.encodeBitrate ? `2-pass, ${formatKbps(film.encodeBitrate)}` : "2-pass, no bitrate yet";
  }
  return film.encodeCrf == null ? "No CRF yet" : `CRF ${formatDecimal(film.encodeCrf, 2)}`;
}

/** The CRF or bitrate the finished video was made with; null while there is none, or when nobody wrote it down. */
export function encodedRate(film: Film): { crf: number | null; bitrate: number | null } | null {
  if (!film.videoReady && !film.hasFinal) return null;
  if (film.encode?.running || film.encode?.interrupted) return null;
  const rate = film.encodeResult ?? film.encode?.rate;
  if (!rate || (rate.crf === null && rate.bitrate === null)) return null;
  return rate.crf === null ? { crf: null, bitrate: rate.bitrate } : { crf: rate.crf, bitrate: null };
}

/** Like rateText, but of the video that exists. film.json can hold another value since. */
export function encodedRateText(film: Film): string {
  const rate = encodedRate(film);
  if (!rate) return rateText(film);
  return rateText({ encodeRc: rate.crf === null ? "2pass" : "crf", encodeCrf: rate.crf, encodeBitrate: rate.bitrate });
}

/** The settings of film.json now, which is what the next encode uses. */
export function filmSettings(film: Film): FilmSetting[] {
  const video = film.videoConfig;
  if (!video) return [];
  const source = film.sourceInfo;
  const fields = planFields(film.planTxt);
  const encode = fields.get("Encode") ?? "";
  const planned = {
    rate: /CRF\s*[\d.]+/i.exec(encode)?.[0] ?? "",
    preset: /--preset\s+(\S+)/i.exec(encode)?.[1] ?? "",
    tune: fields.get("Tune") ?? "",
  };
  const row = (label: string, value: string, plan = ""): FilmSetting =>
    plan && comparable(plan) !== comparable(value) ? { label, value, planned: plan } : { label, value };

  const [left, right] = video.crop;
  const cropped = video.crop.some((side) => side > 0);
  const size = `${video.width}×${video.height}`;
  const from = source?.width ? `${source.width}×${source.height}` : "";
  const expected = encodedRate(film) ? null : predictRate(film, savedRate(film))?.sizeMb;
  const rows: FilmSetting[] = [
    { ...row(
      "Picture",
      [
        from && from !== size ? `${from} to ${size}` : size,
        cropped && cropText(video.crop),
        film.hasHdr ? "" : "SDR",
        source?.width && Math.abs(video.width - (source.width - left - right)) > 2 && video.resize,
      ]
        .filter(Boolean)
        .join(", "),
    ), why: cropped ? CROP_FROM[video.cropFrom ?? ""] : undefined },
    row("Length", [source?.seconds && formatDuration(source.seconds), source?.fps && fps(source.fps)].filter(Boolean).join(", ")),
    { ...row("Rate", rateText(film), film.encodeRc === "2pass" ? "" : planned.rate), why: rateWhy(film) },
    row("Expected size", expected ? `${formatSize(expected)} of video` : ""),
    row("Encoder", `${film.codec} ${video.preset}`, planned.preset && `${film.codec} ${planned.preset}`),
    tuneRow(tuneText(film), planned.tune),
  ];
  if (film.hasHdr) {
    const { source: from, output, problems } = hdrSummary(film);
    rows.push(row("HDR", problems.length ? `${from}, cannot be encoded` : from === output ? output : `${from}, encoded as ${output}`));
    if (film.isP7Fel) rows.push(row("FEL layer", video.bake ? "baked into the picture" : "dropped"));
    rows.push(row("Max CLL", video.max_cll ? video.max_cll.replace(/\s*,\s*/, ", ") : "not set"));
  }
  if (video.x265_extra.trim()) rows.push(row("Extra flags", video.x265_extra.trim()));
  const parts = video.edgeRanges.length;
  if (video.edges.length || parts) {
    const whole = video.edges.length ? `${video.edges.length} ${video.edges.length === 1 ? "fix" : "fixes"}` : "";
    rows.push(row("Dirty lines", [whole, parts ? `${parts} ${parts === 1 ? "part" : "parts"} of the film` : ""].filter(Boolean).join(", ")));
  }
  return rows.filter((item) => item.value);
}

function fps(value: string): string {
  const [num, den = 1] = value.split("/").map(Number);
  return num > 0 && den > 0 ? `${formatDecimal(num / den, 3)} fps` : "";
}

/** What happens after the video: "1 audio track to convert, 2 subtitles, chapters". */
export function afterEncodeText(film: Film): string {
  const audio = Math.max(0, (film.audioNeeded ?? 0) - (film.audioDone ?? 0));
  const kept = (film.audio ?? []).filter((track) => track.engine !== "skip").length;
  const subs = film.subtitleEnabledCount ?? 0;
  return [
    audio ? `${audio} audio track${audio === 1 ? "" : "s"} to convert` : `${kept} audio track${kept === 1 ? "" : "s"}`,
    subs ? `${subs} subtitle${subs === 1 ? "" : "s"}` : "no subtitles",
    film.chapters ? "chapters" : "no chapters",
  ].join(", ");
}
