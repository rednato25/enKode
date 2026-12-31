import type { BframesData, Film, TestData, TestProgress, TestRowData } from "../../data/types";
import type { FilmBundle } from "../bridge";
import { normalizeTestCrfInput } from "../testCrfDefaults";
import { variantGain } from "../variantGain";
import { formatDecimal, formatThousands } from "./format";

export function extractTestBlock(plan: string | null): string | null {
  if (!plan) return null;
  const startMatch = /----\s*(?:teste|tests)\s*\(film test\)\s*----/i.exec(plan);
  if (!startMatch) return null;
  const start = startMatch.index;
  const rest = plan.slice(start);
  const endMatch = /\[CRF\s+(?:rezultat|result)\]/i.exec(rest);
  return endMatch ? plan.slice(start, start + endMatch.index) : rest;
}

/** The engine prints "-" for a value it did not measure. */
const shown = (value: string) => (value === "-" ? "—" : value);
const fixed2 = (value: number) => (Number.isFinite(value) ? value.toFixed(2) : "—");

/** tests\progress.json, written by film test about every two seconds. */
export function parseTestProgress(text: string | null | undefined): TestProgress | undefined {
  try {
    const raw = JSON.parse(text ?? "null") as Record<string, unknown> | null;
    if (!raw || (raw.kind !== "sample" && raw.kind !== "encode" && raw.kind !== "vmaf")) return undefined;
    const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
    return {
      kind: raw.kind,
      tag: String(raw.tag ?? ""),
      index: number(raw.index) ?? 0,
      count: number(raw.count) ?? 0,
      percent: number(raw.percent),
      secondsLeft: number(raw.seconds_left),
      fps: number(raw.fps),
    };
  } catch {
    return undefined;
  }
}

export interface TestCheckData {
  bframes?: BframesData;
  settingsChanged: string[];
}

/** tests/checks.json from film teste / film test: B-frames histograms and settings no longer matching the film. */
export function parseTestChecks(text: string | null | undefined): Record<string, TestCheckData> {
  const out: Record<string, TestCheckData> = {};
  try {
    const raw = JSON.parse(text ?? "null") as { tests?: unknown } | null;
    if (!raw || typeof raw.tests !== "object" || raw.tests === null || Array.isArray(raw.tests)) return out;
    for (const [name, value] of Object.entries(raw.tests as Record<string, unknown>)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const item = value as { bframes?: unknown; settings_changed?: unknown };
      const changed = Array.isArray(item.settings_changed)
        ? item.settings_changed.filter((text: unknown): text is string => typeof text === "string" && Boolean(text.trim()))
        : [];
      let bframes: BframesData | undefined;
      if (item.bframes && typeof item.bframes === "object" && !Array.isArray(item.bframes)) {
        const rawB = item.bframes as { limit?: unknown; hit?: unknown; buckets?: unknown };
        if (
          typeof rawB.limit === "number" &&
          Number.isInteger(rawB.limit) &&
          rawB.limit >= 1 &&
          typeof rawB.hit === "number" &&
          Number.isFinite(rawB.hit) &&
          Array.isArray(rawB.buckets) &&
          rawB.buckets.length === rawB.limit + 1 &&
          rawB.buckets.every((bucket) => typeof bucket === "number" && Number.isFinite(bucket))
        ) {
          bframes = { limit: rawB.limit, hit: rawB.hit, buckets: rawB.buckets as number[] };
        }
      }
      if (changed.length || bframes) out[name] = { settingsChanged: changed, ...(bframes ? { bframes } : {}) };
    }
  } catch {
    // Older or malformed checks must not hide the table itself.
  }
  return out;
}

/** prepare.json, there only during a step before the encoder. */
export function parseIndexProgress(text: string | null | undefined): Film["indexProgress"] {
  try {
    const raw = JSON.parse(text ?? "null") as { kind?: unknown; percent?: unknown; seconds_left?: unknown } | null;
    if (typeof raw?.percent !== "number") return undefined;
    const kind = raw.kind === "layers" || raw.kind === "rpu" || raw.kind === "cll" ? raw.kind : "index";
    return { kind, percent: raw.percent, secondsLeft: typeof raw.seconds_left === "number" ? raw.seconds_left : null };
  } catch {
    return undefined;
  }
}

/** `sourceKbps`: the bitrate of the video track, better than the one saved with older tests. */
export function parseTests(bundle: FilmBundle, sourceKbps?: number | null): TestData | null {
  const source = bundle.testsResultTxt?.trim()
    ? bundle.testsResultTxt
    : extractTestBlock(bundle.planTxt);
  if (!source) return null;

  const lines = source.split(/\r?\n/);
  const headerIndex = lines.findIndex((line) => /test\s+kb\/s/i.test(line));
  if (headerIndex < 0) return null;

  const variantsByName: Record<string, string[]> = {};
  try {
    const parsed = JSON.parse(bundle.testsVariantsJson ?? "{}") as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [name, values] of Object.entries(parsed)) {
        if (Array.isArray(values) && values.every((value) => typeof value === "string")) {
          variantsByName[name] = values;
        }
      }
    }
  } catch {
    // An older or malformed manifest must not hide otherwise readable test rows.
  }

  let sourceBitrateKbps: number | null = sourceKbps ?? null;
  try {
    const points = JSON.parse(bundle.testsCrfPointsJson ?? "null") as { src_kbps?: unknown } | null;
    if (!sourceBitrateKbps && typeof points?.src_kbps === "number" && Number.isFinite(points.src_kbps) && points.src_kbps > 0) {
      sourceBitrateKbps = points.src_kbps;
    }
  } catch {
    // crf_points.json is optional; the rest of the test table is still readable.
  }

  const rawRows: {
    test: string;
    crf: number | null;
    bitrate: number | null;
    variant: boolean;
    /** Measured at another picture size or on another sample, so it says nothing about the film as it is now. */
    stale: boolean;
    settingsChanged?: string[];
    bframes?: BframesData;
    settings: string[];
    kbps: number;
    qpI: string;
    qpP: string;
    qpB: string;
    ratio: number;
    vmaf: number;
    low5: number;
  }[] = [];

  for (let index = headerIndex + 1; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) {
      if (rawRows.length) break;
      continue;
    }
    const match = /^(\S+)\s+(?:([*x])\s+)?(\d+(?:\.\d+)?)\s+([\d.]+|-)\s+([\d.]+|-)\s+([\d.]+|-)\s+([\d.]+|-)\s+([\d.]+|-)\s+([\d.]+|-)$/.exec(line);
    if (!match) {
      if (rawRows.length) break;
      continue;
    }
    const crfMatch = /^crf_([\d.]+)/.exec(match[1]);
    const bitrateMatch = /^abr_(\d+)/.exec(match[1]);
    rawRows.push({
      test: match[1],
      crf: crfMatch ? Number(crfMatch[1]) : null,
      bitrate: bitrateMatch ? Number(bitrateMatch[1]) : null,
      variant: match[2] === "*",
      stale: match[2] === "x",
      settings: variantsByName[match[1]] ?? [],
      kbps: Number(match[3]),
      qpI: match[4],
      qpP: match[5],
      qpB: match[6],
      ratio: Number(match[7]),
      vmaf: Number(match[8]),
      low5: Number(match[9]),
    });
  }
  const checks = parseTestChecks(bundle.testsChecksJson);
  for (const row of rawRows) {
    const check = checks[row.test];
    if (!check) continue;
    if (check.settingsChanged.length) {
      row.settingsChanged = check.settingsChanged;
      row.stale = true;
    }
    if (check.bframes) row.bframes = check.bframes;
  }
  if (!rawRows.length) return null;

  const abrRows = rawRows.filter((row) => /^abr_/.test(row.test));
  const fixedBitrateMode = abrRows.length > 0;
  const displayRows = fixedBitrateMode ? abrRows : rawRows;

  const recLine = lines.find((line) => /(?:recomandat de teste|recommended by tests)/i.test(line)) ?? "";
  const recMatch = fixedBitrateMode
    ? null
    : /CRF\s*([\d.]+)\s*->\s*(?:pe tot filmul|(?:for )?(?:the )?full film)\s*~?([\d]+)\s*kb\/s,\s*QP B\s*~?([\d.]+),\s*(?:raport|ratio)\s*~?([\d.]+)/i.exec(recLine);
  const recommendedCrf = recMatch ? Number(recMatch[1]) : null;
  const predictedKbps = recMatch ? Number(recMatch[2]) : null;

  // One row at most: the recommended CRF, or the measured one nearest to it.
  let markedIndex = -1;
  let markedDistance = Infinity;
  if (recommendedCrf !== null) {
    displayRows.forEach((row, index) => {
      if (row.crf === null || row.variant || row.stale) return;
      const distance = Math.abs(row.crf - recommendedCrf);
      if (distance < markedDistance) {
        markedIndex = index;
        markedDistance = distance;
      }
    });
  }
  const markOf = (index: number): TestRowData["mark"] => {
    if (index !== markedIndex) return null;
    return markedDistance < 0.001 ? "recommended" : "nearest";
  };
  // Every test of the film settings counts, also the CRF ones that a fixed-bitrate table does not show.
  const baseTests = rawRows.filter((row) => !row.variant && !row.stale);
  const rows: TestRowData[] = displayRows.map((row, index) => ({
    id: row.test,
    test: row.test,
    variant: row.variant,
    stale: row.stale,
    settingsChanged: row.settingsChanged,
    bframes: row.bframes,
    settings: row.settings,
    crf: row.crf,
    bitrate: row.bitrate,
    mark: markOf(index),
    gain: row.variant ? variantGain(row, baseTests) : undefined,
    kbps: formatThousands(row.kbps),
    qpI: shown(row.qpI),
    qpP: shown(row.qpP),
    qpB: shown(row.qpB),
    ratio: fixed2(row.ratio),
    vmaf: fixed2(row.vmaf),
    low5: fixed2(row.low5),
  }));

  const planTestList = /^\s*film test\s+([\d.,\s]+)/im.exec(bundle.planTxt ?? "")?.[1]?.trim();
  const applyCrf = recommendedCrf !== null ? formatDecimal(recommendedCrf, 1) : undefined;
  const fixedTarget = fixedBitrateMode ? (displayRows[0].bitrate ?? Math.round(displayRows[0].kbps)) : null;
  return {
    crfInput: normalizeTestCrfInput(planTestList) || applyCrf || rows[0].test.replace(/^crf_/, ""),
    applyCrf,
    bitrate: {
      sourceKbps: sourceBitrateKbps,
      targetKbps: fixedTarget ?? predictedKbps,
      capKbps: sourceBitrateKbps !== null ? sourceBitrateKbps * 0.75 : null,
    },
    rows,
    files: bundle.testFiles.filter((file) => /^(?:sample_(?:src|\d+)|crf_.*|abr_.*)\.mkv$/i.test(file)),
  };
}
