import type { Film, PillTone } from "../data/types";

export interface CheckLine {
  tone: PillTone;
  label: string;
  note: string;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

function freshnessLine(film: Film): CheckLine {
  const freshness = film.finalFreshness;
  if (!film.hasFinal) return { tone: "neutral", label: "No final MKV", note: "Run mux to make it." };
  if (!freshness) {
    return { tone: "neutral", label: "Unknown", note: "The engine does not say whether this final is up to date. Update the engine and verify." };
  }
  if (freshness.video_stale) {
    return { tone: "run", label: "Needs a new encode", note: "Video settings changed after the last encode." };
  }
  if (freshness.mux_stale) {
    return { tone: "run", label: "Needs a new mux", note: "Audio, subtitles, chapters or tags changed after the last mux." };
  }
  if (!freshness.encoded_key || !freshness.mux_key_saved) {
    return { tone: "neutral", label: "Made before change tracking", note: "Later changes cannot be compared with this final. The next mux records it." };
  }
  return { tone: "ok", label: "Up to date", note: "Video and mux match the current settings." };
}

function verifyLine(film: Film): CheckLine & { short: string } {
  const verify = film.finalVerify;
  if (!verify) return { tone: "neutral", label: "Not run", short: "Not verified", note: "Checks streams, names, HDR and duration of the final MKV." };
  if (film.finalFreshness?.verify_stale === true) {
    return { tone: "run", label: "Older final", short: "Verified before the last mux", note: "The final changed after this check. Verify again." };
  }
  const warnings = verify.warnings ? plural(verify.warnings, "warning") : "";
  if (!verify.ok) {
    const problems = [plural(verify.errors, "error"), warnings].filter(Boolean).join(", ");
    const firstError = (verify.output ?? "")
      .split(/\r?\n/)
      .map((line) => /^\s*(?:ERROR|EROARE)\b[\s:;-]*(.*)$/i.exec(line)?.[1]?.trim())
      .find((line): line is string => Boolean(line));
    return {
      tone: "run",
      label: problems,
      short: `Verify found ${problems}`,
      note: firstError ? `First error: ${firstError.replace(/\.$/, "")}.` : "Open the output to see what failed.",
    };
  }
  return {
    tone: verify.warnings ? "run" : "ok",
    label: warnings ? `Passed with ${warnings}` : "Passed",
    short: warnings ? `Verified, ${warnings}` : "Verified",
    note: verify.at ? `Checked ${verify.at.slice(0, 16).replace("T", " ")}.` : "",
  };
}

function vmafLine(film: Film): CheckLine {
  const vmaf = film.finalVmaf;
  const hdr = film.hasHdr ? " On HDR the numbers are only indicative." : "";
  if (!vmaf) {
    const tests = film.testsVmafFiles?.length ?? 0;
    const note = tests ? `The tests have ${plural(tests, "VMAF result")}.` : film.hasTests ? "The tests ran without VMAF." : "Optional.";
    return { tone: "neutral", label: "Not measured", note: note + hdr };
  }
  if (film.finalFreshness?.vmaf_stale) return { tone: "run", label: "Older final", note: `Measured before the last encode.${hdr}` };
  return {
    tone: "ok",
    label: `${vmaf.mean.toFixed(2)} mean`,
    note: `5% low ${vmaf.p5.toFixed(2)}, min ${vmaf.min.toFixed(2)}.${hdr}`,
  };
}

/** What the release page says about the final MKV. */
export function finalChecks(film: Film) {
  return { freshness: freshnessLine(film), verify: verifyLine(film), vmaf: vmafLine(film) };
}
