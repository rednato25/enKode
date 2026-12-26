import type { BframesData, LogTone } from "../../data/types";

export interface ParsedProgress {
  frames: number;
  totalFrames?: number;
  fps: number;
  kbps: number;
  sizeMb: number;
}

export function parseSseProgress(tail: string | null): ParsedProgress | null {
  if (!tail) return null;
  const lines = tail.split(/[\r\n]+/).map((line) => line.trim()).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    // x264/x265 old pipe lines (x264 12 frames @ ... | 123 kb/s | 1.2 MB) and
    // direct-vpy lines (x264 [8.3%] 1/12 frames @ ... | ... | 0:00:00 [...] | 0.89 KB [10.72 KB]).
    const encoder = /^(?:x26[45]\s+)?(?:\[\s*[\d.]+%\s*\]\s*)?(\d+)(?:\/(\d+))?\s+frames?\s+@\s+([\d.]+)\s+fps\s*\|\s*([\d.]+)\s+kb\/s\s*\|.*?([\d.]+)\s*([KMG]?B)\b/i.exec(line);
    if (encoder) {
      const unit = (encoder[6] || "MB").toUpperCase();
      const rawSize = Number(encoder[5]);
      const sizeMb = unit === "KB" ? rawSize / 1024 : unit === "GB" ? rawSize * 1024 : rawSize;
      return {
        frames: Number(encoder[1]),
        totalFrames: encoder[2] ? Number(encoder[2]) : undefined,
        fps: Number(encoder[3]),
        kbps: Number(encoder[4]),
        sizeMb,
      };
    }
    const vspipe = /^Frame:\s*(\d+)\/(\d+)(?:\s*\(([\d.]+)\s*fps\))?/i.exec(line);
    if (vspipe) {
      return {
        frames: Number(vspipe[1]),
        fps: vspipe[3] ? Number(vspipe[3]) : 0,
        kbps: 0,
        sizeMb: 0,
      };
    }
  }
  return null;
}

export function parseFinalStats(tail: string | null): ParsedProgress | null {
  if (!tail) return null;
  const lines = tail.split(/[\r\n]+/).map((line) => line.trim());
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    const x265 = /^encoded\s+(\d+)\s+frames\s+in\s+[\d.]+s\s+\(([\d.]+)\s+fps\),\s+([\d.]+)\s+kb\/s/i.exec(line);
    if (x265) {
      return { frames: Number(x265[1]), fps: Number(x265[2]), kbps: Number(x265[3]), sizeMb: 0 };
    }
    const x264 = /^encoded\s+(\d+)\s+frames,\s*([\d.]+)\s+fps,\s*([\d.]+)\s+kb\/s,\s+duration\s+/i.exec(line);
    if (x264) {
      return { frames: Number(x264[1]), fps: Number(x264[2]), kbps: Number(x264[3]), sizeMb: 0 };
    }
  }
  return null;
}

const X264_MAX_BFRAMES = 16;
const BFRAMES_LIMIT_PERCENT = 5;
export const BFRAMES_TITLE =
  "The last value of x264's consecutive B-frames histogram: the share of runs that reached the bframes limit. Up to 5% is the target.";

/** The last consecutive B-frames histogram in an x264 log tail. The last bucket reached the bframes limit. */
export function parseBframes(tail: string | null): BframesData | undefined {
  if (!tail) return undefined;
  const lines = tail.split(/[\r\n]+/).map((line) => line.trim()).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = /consecutive B-frames:\s*(.+)$/i.exec(lines[index]);
    if (!match) continue;
    const tokens = match[1].trim().split(/\s+/);
    if (tokens.length < 2 || !tokens.every((token) => /^\d+(?:\.\d+)?%$/.test(token))) return undefined;
    const buckets = tokens.map((token) => Number(token.slice(0, -1)));
    if (!buckets.every(Number.isFinite)) return undefined;
    return { limit: buckets.length - 1, hit: buckets[buckets.length - 1], buckets };
  }
  return undefined;
}

/** Advice for an x264 B-frames histogram: the last bucket is the share of runs that reached the limit. */
export function bframesAdvice(bframes: Pick<BframesData, "limit" | "hit"> | undefined): string | undefined {
  if (!bframes || !Number.isFinite(bframes.hit) || bframes.hit <= BFRAMES_LIMIT_PERCENT) return undefined;
  const percent = bframes.hit;
  if (bframes.limit >= X264_MAX_BFRAMES) {
    return `B-frames ${bframes.limit}: ${percent.toFixed(1)}% reached the limit — already at the maximum`;
  }
  const low = Math.min(X264_MAX_BFRAMES, bframes.limit + 2);
  const high = Math.min(X264_MAX_BFRAMES, bframes.limit + 4);
  return `B-frames ${bframes.limit}: ${percent.toFixed(1)}% reached the limit — try ${low === high ? low : `${low}–${high}`}`;
}

/** x264's last consecutive B-frames value is the share of runs that reached the bframes limit. */
export function bframesHint(tail: string | null): string | undefined {
  return bframesAdvice(parseBframes(tail));
}

export function encodeLogTone(line: string): LogTone {
  if (/^encoded\s+\d+\s+frames/i.test(line)) return "dim";
  if (/^x26[45]\s+\[(?:info|debug)\]/i.test(line.trim())) return "info";
  if (/^\d+\s+frames:/i.test(line.trim())) return "hi";
  return "default";
}

export function logLinesFromTail(tail: string | null, active: boolean): { text: string; tone: LogTone }[] {
  if (!tail) return [];
  const lines = tail
    .split(/[\r\n]+/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);
  const keep = active ? 20 : 12;
  return lines.slice(-keep).map((line) => ({ text: line, tone: encodeLogTone(line) }));
}
