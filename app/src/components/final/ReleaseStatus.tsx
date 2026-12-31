import { formatKbps } from "../../lib/units";
import { useEffect, useState } from "react";
import type { Film } from "../../data/types";
import { folderSizes } from "../../lib/bridge";
import type { DescribeResult } from "../../lib/description";
import { finalChecks } from "../../lib/finalChecks";
import { Pill } from "../Pill";

const sizes = new Map<string, number>();

/** Size of the final MKV. Read once per mux, and shown at once when the page opens again. */
function useFinalSize(film: Film): number | null {
  const { path, hasFinal } = film;
  const key = `${path}|${film.finalFreshness?.mux_at ?? ""}|${film.finalFreshness?.mux_key_saved ?? ""}`;
  const [size, setSize] = useState(() => sizes.get(key) ?? null);
  useEffect(() => {
    if (!path || !hasFinal) {
      setSize(null);
      return;
    }
    const known = sizes.get(key);
    setSize(known ?? null);
    if (known) return;
    let cancelled = false;
    folderSizes([path])
      .then(([found]) => {
        if (!found?.finalBytes) return;
        sizes.set(key, found.finalBytes);
        if (!cancelled) setSize(found.finalBytes);
      })
      .catch(() => undefined); // the line simply has no size
    return () => {
      cancelled = true;
    };
  }, [hasFinal, key, path]);
  return size;
}

export function gigabytes(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(bytes < 10 * 1024 ** 3 ? 2 : 1)} GB`;
}

/** One line: is the release there, is it checked, how big is it. */
export function ReleaseStatus({ film, described }: { film: Film; described: DescribeResult | null }) {
  const size = useFinalSize(film);
  const { freshness, verify } = finalChecks(film);
  const own = described?.films.find((item) => item.name === film.release) ?? described?.films[0];
  const share = own?.size_percent;
  const kbps = film.encodeKbps ?? own?.bitrate;
  return (
    <div className="relstatus" aria-label="Release status">
      <Pill tone={film.hasFinal ? freshness.tone : "neutral"} title={freshness.note}>
        {film.hasFinal ? (freshness.tone === "run" ? freshness.label : "Final ready") : film.movedFinal ? "Final MKV renamed" : "No final MKV yet"}
      </Pill>
      {film.hasFinal ? <span data-tone={verify.tone}>{verify.short}</span> : null}
      {size ? <span className="mono">{gigabytes(size)}</span> : null}
      {share ? <span>{share}% of source</span> : null}
      {kbps ? <span className="mono">{formatKbps(kbps)}</span> : null}
    </div>
  );
}
