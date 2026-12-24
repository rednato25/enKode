import type { Film } from "../data/types";

export interface HdrSummary {
  /** "Dolby Vision P7 FEL + HDR10", or "SDR". */
  source: string;
  /** "Dolby Vision P8.1 + HDR10" */
  output: string;
  /** Cases the engine refuses to encode. */
  problems: string[];
}

/** What the source carries, what the encode keeps, and what cannot be encoded. */
export function hdrSummary(film: Film): HdrSummary {
  const { dvProfile, dvEl, hdr10plus, transfer } = film.sourceInfo ?? {};
  const problems: string[] = [];
  if (dvProfile === 5) {
    problems.push(
      "Dolby Vision profile 5 cannot be encoded: it has no HDR10 picture underneath. Use an HDR10, profile 7 or profile 8.1 source.",
    );
  }
  if (transfer === "arib-std-b67") {
    problems.push("HLG cannot be encoded: only HDR10 and SDR sources are supported.");
  }
  if (!film.hasHdr) return { source: transfer === "arib-std-b67" ? "HLG" : "SDR", output: "SDR", problems };
  if (film.codec === "x264") {
    problems.push("x264 loses HDR, so this film will not start. Create it again with x265.");
  }
  const plus = hdr10plus ? "HDR10+" : "HDR10";
  if (dvProfile === 5) return { source: "Dolby Vision P5", output: "Cannot be encoded", problems };
  const layer = dvProfile === 7 && dvEl ? ` ${dvEl}` : "";
  return {
    source: dvProfile ? `Dolby Vision P${dvProfile}${layer} + ${plus}` : plus,
    output: dvProfile ? `Dolby Vision P8.1 + ${plus}` : plus,
    problems,
  };
}

const CLL_ORIGIN: Record<string, string> = {
  measured: "Measured on the encoded picture.",
  masurat: "Measured on the encoded picture.",
  rpu_full: "From the Dolby Vision metadata of the whole film.",
  rpu_10s: "From the first 10 seconds of Dolby Vision metadata, so it may be too low.",
  ffprobe: "From the HDR10 metadata of the source.",
  source: "From the HDR10 metadata of the source.",
};

export function cllOrigin(maxCll: string, from?: string): string {
  if (!maxCll.trim()) return "Not set: x265 would write 1000,400.";
  return CLL_ORIGIN[from ?? ""] ?? "Origin unknown.";
}

/** Max CLL still comes from metadata and the encode will measure it first. */
export function cllWillBeMeasured(film: Film): boolean {
  const config = film.videoConfig;
  return Boolean(film.hasHdr) && config?.cll_mode === "full" && !isMeasured(config.max_cll_from);
}

export function isMeasured(from?: string): boolean {
  return from === "measured" || from === "masurat";
}
