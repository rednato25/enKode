export function parseFinalVerify(text?: string | null) {
  if (!text) return undefined;
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    if (!raw || typeof raw !== "object") return undefined;
    return {
      ok: Boolean(raw.ok),
      errors: Number(raw.errors ?? 0),
      warnings: Number(raw.warnings ?? 0),
      output: typeof raw.output === "string" ? raw.output : "",
      at: typeof raw.at === "string" ? raw.at : undefined,
      final: typeof raw.final === "string" ? raw.final : undefined,
    };
  } catch {
    return undefined;
  }
}

export function parseFinalVmaf(text?: string | null) {
  if (!text) return undefined;
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || raw.error) return undefined;
    const worst = Array.isArray(raw.worst)
      ? raw.worst
          .map((item) => (Array.isArray(item) && item.length >= 2 ? [Number(item[0]), Number(item[1])] as [number, number] : null))
          .filter((item): item is [number, number] => item !== null)
      : [];
    return {
      mean: Number(raw.mean ?? 0),
      median: Number(raw.median ?? 0),
      p5: Number(raw.p5 ?? 0),
      min: Number(raw.min ?? 0),
      frames: Number(raw.frames ?? 0),
      sec: Number(raw.sec ?? 0),
      worst,
    };
  } catch {
    return undefined;
  }
}

export function slowPicsLinksFromConfig(links?: { slowpics?: unknown; proofs?: unknown }): string[] | undefined {
  const raw: unknown[] = Array.isArray(links?.slowpics) ? [...links.slowpics] : [];
  if (links?.proofs && typeof links.proofs === "object" && !Array.isArray(links.proofs)) {
    for (const value of Object.values(links.proofs)) {
      if (value && typeof value === "object" && typeof (value as { url?: unknown }).url === "string") {
        raw.push((value as { url: string }).url);
      }
    }
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const url = item.trim().replace(/\/+$/, "");
    if (!url.startsWith("https://slow.pics/c/") || seen.has(url)) continue;
    seen.add(url);
    result.push(url);
  }
  return result.length ? result : undefined;
}
