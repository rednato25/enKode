import { parse, type ParseError } from "jsonc-parser";

export type JobPhase = "encode" | "test" | "audio" | "mux" | "cll" | "queue";

export interface RawVideo {
  crop?: number[];
  crop_from?: string;
  width?: number | null;
  height?: number | null;
  resize?: string;
  rc?: string;
  bitrate?: number | null;
  crf?: number | null;
  preset?: string;
  bake?: boolean;
  hdr?: boolean;
  dv?: boolean;
  max_cll?: string;
  max_cll_from?: string;
  measure_cll?: boolean;
  cll_mode?: string;
  tune?: Record<string, string | number>;
  dither?: string;
  x265_extra?: string;
  filters?: {
    deinterlace?: unknown;
    edges?: string[];
    edge_ranges?: { from?: number; to?: number; lines?: string[]; auto?: boolean }[];
  };
}

export interface RawAudio {
  track?: number;
  stream?: number;
  title?: string;
  lang?: string;
  channels?: number;
  commentary?: boolean;
  default?: boolean;
  action?: string;
  fmt?: string;
  bitrate?: number;
  downmix?: string;
  layout?: string;
  desc?: string;
  done?: boolean;
  file?: string;
  engine?: string;
  src?: string;
  label?: string;
  bits?: number;
  suffix?: string;
  mkv_name?: string;
  /** Edited audio delay in milliseconds; when absent, an added track uses added_from.delay_ms. */
  delay_ms?: number;
  /** Set when this track is taken from another version or cut instead of the film source. */
  added_from?: { file?: string; track?: number; name?: string; delay_ms?: number };
}

export interface RawSubtitle {
  file?: string;
  lang?: string;
  name?: string;
  default?: boolean;
  forced?: boolean;
  enabled?: boolean;
  codec?: string;
  src_id?: number;
  origin?: string;
}

export interface RawFilmJson {
  name?: string;
  source?: string;
  codec?: string;
  tier?: string;
  created?: string;
  title?: string;
  chapters?: boolean;
  subs_auto?: boolean;
  subs_policy?: { pgs?: boolean };
  video?: RawVideo;
  info?: {
    width?: number;
    height?: number;
    fps?: string;
    frames?: number;
    dv_profile?: number | null;
    dv_el?: string | null;
    hdr10plus?: boolean;
    transfer?: string;
    l1_cll?: number | null;
    l1_fall?: number | null;
    l5?: Record<string, number>;
  };
  interlace_scan?: unknown;
  crop_scan?: { crop?: number[]; varies?: boolean; notes?: string[] } | null;
  audio?: RawAudio[];
  subs?: RawSubtitle[];
  tags?: Record<string, unknown>;
  links?: { slowpics?: unknown; proofs?: unknown };
}

export interface RawEncodeJson {
  codec?: string;
  tier?: string;
  rc?: string;
  crf?: number | null;
  bitrate?: number | null;
  preset?: string;
  tune?: Record<string, string | number>;
  extra?: string;
  started?: string | null;
  finished?: string | null;
  stats?: {
    frames?: number;
    fps?: number;
    kbps?: number;
    avg_qp?: number;
    b_qp?: number;
  } | null;
}

export function parseJsonc<T>(text: string): T | null {
  try {
    const errors: ParseError[] = [];
    const value = parse(text, errors, { allowTrailingComma: true, disallowComments: false });
    return value as T;
  } catch {
    return null;
  }
}
