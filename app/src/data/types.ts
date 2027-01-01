import type { TestSample } from "../lib/bridge";
import type { QuickCompare } from "../lib/quickCompare";
import type { CrfModel } from "../lib/crfModel";
import type { VariantGain } from "../lib/variantGain";

/** The steps before the encoder starts, as prepare.json names them. */
export type PrepareKind = "index" | "layers" | "rpu" | "cll";

export type TabKey =
  | "overview"
  | "video"
  | "tests"
  | "audio"
  | "subtitles"
  | "mux"
  | "encode"
  | "final";

export type StepState = "done" | "active" | "pending" | "optional";
export type BadgeTone = "default" | "blue" | "amber";
export type PillTone = "ok" | "run" | "neutral";
export type ValueTone = "default" | "ok" | "accent" | "warn";
export type LogTone = "info" | "hi" | "dim" | "default";

export interface FilmBadge {
  label: string;
  tone?: BadgeTone;
}

export interface HeaderStatus {
  label: string;
  tone: PillTone;
}

export interface FilmChecklistItem {
  key: string;
  done: boolean;
  detail: string;
}

export interface FinalFreshness {
  final_exists: boolean;
  video_key: string;
  encoded_key?: string | null;
  video_stale?: boolean | null;
  mux_key: string;
  mux_key_saved?: string | null;
  mux_stale?: boolean | null;
  mux_at?: string | null;
  verify_present: boolean;
  verify_ok?: boolean | null;
  verify_errors?: number | null;
  verify_warnings?: number | null;
  verify_stale?: boolean | null;
  vmaf_present?: boolean;
  vmaf_stale?: boolean | null;
}

export interface FinalVerifyData {
  ok: boolean;
  errors: number;
  warnings: number;
  output: string;
  at?: string;
  final?: string;
}

export interface FinalVmafData {
  mean: number;
  median: number;
  p5: number;
  min: number;
  frames: number;
  sec?: number;
  worst?: [number, number][];
}

/** x264 consecutive B-frames histogram: buckets[0..limit], buckets[limit] = hit, in percent. */
export interface BframesData {
  limit: number;
  hit: number;
  buckets: number[];
}

export interface WorkflowItem {
  key: TabKey;
  label: string;
  state: StepState;
  detail: string;
}

export interface EdgeRange {
  from: number;
  to: number;
  lines: string[];
  /** Made by Detect, which may replace it. */
  auto: boolean;
}

export interface VideoConfig {
  crop: number[];
  width: number;
  height: number;
  resize: string;
  rc: "crf" | "2pass";
  bitrate: number | null;
  crf: number | null;
  preset: string;
  bake: boolean;
  max_cll: string;
  /** Where max_cll comes from, as the engine writes it: measured, rpu_full, rpu_10s, ffprobe, source, missing. */
  max_cll_from?: string;
  dither: string;
  measure_cll: boolean;
  cll_mode: "full" | "source" | "off";
  /** Who chose the crop: "auto", "L5", "manual" or "copy". */
  cropFrom?: string;
  x265_extra: string;
  /** QTGMC/TIVTC setting saved in video.filters.deinterlace. */
  deinterlace: import("../lib/deinterlace").DeinterlaceSetting | null;
  /** Last field analysis saved by `film deinterlace --scan` or `film new`. */
  interlaceScan: import("../lib/deinterlace").InterlaceScan | null;
  /** The crop measured on the picture, and what it found odd (IMAX scenes, a logo, other Dolby Vision metadata). */
  cropScan: { crop: number[]; notes: string[] } | null;
  edges: string[];
  /** Repairs that replace `edges` on some frames, both ends included. */
  edgeRanges: EdgeRange[];
  tune: Record<string, string | number>;
}

export interface AudioTrackData {
  index: number;
  track: number;
  stream?: number;
  src: string;
  label: string;
  title: string;
  lang: string;
  channels?: number;
  bits?: number;
  commentary: boolean;
  default: boolean;
  action: string;
  engine: string;
  fmt: string;
  bitrate: number;
  downmix: string;
  /** Chosen by the user when the source does not name its layout. */
  layout: string;
  suffix: string;
  mkvName: string;
  desc: string;
  file: string;
  done: boolean;
  /** Milliseconds the audio starts after the picture; negative starts earlier. */
  delayMs: number;
  shimLog?: string;
  /** The other file this track was added from, when it is not the film source. */
  addedFrom?: { file: string; track: number; name: string; delayMs: number };
}

export interface SubtitleTrackData {
  index: number;
  file: string;
  lang: string;
  name: string;
  default: boolean;
  forced: boolean;
  enabled: boolean;
  codec?: string;
  srcId?: number;
  /** Where the subtitle is from (iTunes, subs.ro), when the user typed it. */
  origin?: string;
}

/** What a finished encode was made with and what came out. */
export interface EncodeResult {
  crf: number | null;
  bitrate: number | null;
  preset?: string;
  frames: number;
  fps: number;
  kbps: number;
  qpB: number | null;
  /** Wall clock, seconds; null when a time is missing. */
  elapsed: number | null;
}

export interface SourceInfo {
  width: number;
  height: number;
  fps?: string;
  frames?: number;
  dvProfile?: number | null;
  dvEl?: string | null;
  hdr10plus?: boolean;
  /** Transfer curve, when the engine stores it: smpte2084, arib-std-b67 (HLG), bt709. */
  transfer?: string;
  /** Length of the film. */
  seconds?: number | null;
}

/** Where a running film test stands. */
export interface TestProgress {
  kind: "sample" | "encode" | "vmaf";
  /** The test that runs, for example crf_18. */
  tag: string;
  index: number;
  count: number;
  /** Of all tests together; null while the first one starts. */
  percent: number | null;
  secondsLeft: number | null;
  fps: number | null;
}

export interface Film {
  id: string;
  path?: string;
  modified?: number;
  jobPhase?: "encode" | "test" | "audio" | "mux" | "cll" | "queue";
  testFiles?: string[];
  hasFinal?: boolean;
  finalName?: string;
  /** The final MKV was renamed outside enKode: its name now. */
  movedFinal?: string;
  createdAt?: string | null;
  encodeFinishedAt?: string | null;
  hasTests?: boolean;
  testCrfInput?: string;
  hasHdr?: boolean;
  finalFreshness?: FinalFreshness;
  finalVerify?: FinalVerifyData;
  finalVmaf?: FinalVmafData;
  progressLog?: string | null;
  testsVmafFiles?: string[];
  encodeRc?: "crf" | "2pass";
  encodeCrf?: number | null;
  encodeBitrate?: number | null;
  tier?: "compact" | "transparent";
  group?: string;
  containerTitle?: string;
  chapters?: boolean;
  hasChaptersFile?: boolean;
  subsPolicyPgs?: boolean;
  subsAuto?: boolean;
  encodeKbps?: number;
  /** Set while tests run. */
  testProgress?: TestProgress;
  /** Set while the source is indexed before an encode. */
  indexProgress?: { kind?: PrepareKind; percent: number; secondsLeft: number | null };
  testSample?: TestSample;
  /** Other encoder settings at the same bitrate. */
  quickCompare?: QuickCompare;
  /** Curve of the base CRF tests; same tests, same object. */
  crfModel?: CrfModel | null;
  /** When the CRF or bitrate was last chosen, "YYYY-MM-DD HH:MM:SS"; null before the engine recorded it. */
  rateSet?: string | null;
  /** When the newest test ran, same format. */
  testsAt?: string | null;
  /** The finished encode, as its log reports it. */
  encodeResult?: EncodeResult;
  /** The last x264 encode reached its B-frames limit too often; suggestion only, never applied. */
  bframesHint?: string;
  /** The B-frames histogram of the finished x264 encode. */
  bframes?: BframesData;
  isP7Fel?: boolean;
  sourcePath?: string;
  videoConfig?: VideoConfig;
  sourceInfo?: SourceInfo;
  /** Bitrate of the source video, when the engine knows it. */
  sourceKbps?: number | null;
  /** What a new film of this codec and tier starts with, "Make default" included. */
  defaultTune?: Record<string, string>;
  audio?: AudioTrackData[];
  subs?: SubtitleTrackData[];
  subtitleFiles?: string[];
  tags?: { imdb?: string; tmdb?: string; tvdb?: string };
  checklist?: FilmChecklistItem[];
  workflow?: WorkflowItem[];
  nextAction?: string;
  nextKey?: string;
  nextTab?: TabKey;
  nextLabel?: string;
  audioIncludedCount?: number;
  subtitleEnabledCount?: number;
  videoReady?: boolean;
  audioNeeded?: number;
  audioDone?: number;
  audioFiles?: string[];
  planTxt?: string;
  descriptionTxt?: string;
  descriptionPrevTxt?: string;
  slowPicsLinks?: string[];
  plotFiles?: string[];
  /** el.hevc is there, so the baked source can be compared at once. */
  layerReady?: boolean;
  title: string;
  year: string;
  codec: "x264" | "x265";
  subtitle: string;
  status: string;
  statusTone: PillTone;
  section: "working" | "finished";
  steps: StepState[];
  release?: string;
  badges: FilmBadge[];
  headerStatus: HeaderStatus;
  audioCount?: number;
  subtitleCount?: number;
  defaultTab: TabKey;
  tests?: TestData;
  encode?: EncodeData;
  /** Last explicitly saved Final compare inputs (not the generated script). */
  compare?: CompareConfig;
  /** Applied comparison input sets remembered for this film, newest first. */
  compareHistory?: CompareHistoryEntry[];
}

export interface CompareConfig {
  baked: boolean;
  /** Raw editor lines: path|Name|offset. Order is the tab/clip order. */
  extra: string[];
  labels?: boolean;
}

/** One applied comparison input set from film.json → compare_history. */
export interface CompareHistoryEntry extends CompareConfig {
  /** Local ISO timestamp of the last time this input set was applied. */
  at?: string;
}

export interface TestRowData {
  id: string;
  test: string;
  variant?: boolean;
  /** Measured at another picture size or on another sample. */
  stale?: boolean;
  /** Base test made with another tune, preset or extra flags than film.json has now. */
  settingsChanged?: string[];
  /** Last bucket of x264's consecutive B-frames histogram for this test. */
  bframes?: BframesData;
  settings?: string[];
  crf?: number | null;
  bitrate?: number | null;
  /** The CRF the tests recommend, or the measured one nearest to it; null without a recommendation. */
  mark: "recommended" | "nearest" | null;
  /** Variants: against the film settings at the same bitrate; null when their tests cannot tell. */
  gain?: VariantGain | null;
  kbps: string;
  qpI: string;
  qpP: string;
  qpB: string;
  ratio: string;
  vmaf: string;
  low5: string;
}

export interface KeyValueData {
  label: string;
  value: string;
  mono?: boolean;
  tone?: ValueTone;
}

export interface TestData {
  crfInput: string;
  applyCrf?: string;
  bitrate?: {
    sourceKbps: number | null;
    targetKbps: number | null;
    capKbps: number | null;
  };
  rows: TestRowData[];
  /** Encoded samples in tests\\, for VSView. */
  files: string[];
}

export interface EncodeStepData {
  label: string;
  sub: string;
  state: StepState;
}

export interface EncodeLogLine {
  text: string;
  tone?: LogTone;
}

export interface EncodeData {
  running: boolean;
  /** Started without finishing, and no encoder process exists. */
  interrupted: boolean;
  steps: EncodeStepData[];
  progress: {
    percent: number;
    /** Of a running 2-pass encode. */
    pass: 1 | 2 | null;
    frames: number;
    totalFrames: number;
    fps: number;
    /** Average so far, or of the finished encode; 0 before the first frame. */
    kbps: number;
    /** Video so far, MiB. */
    sizeMb: number | null;
    elapsed: number | null;
    secondsLeft: number | null;
    log: EncodeLogLine[];
  };
  /** What the encode was started with, which can differ from film.json now. */
  rate: { crf: number | null; bitrate: number | null };
}
