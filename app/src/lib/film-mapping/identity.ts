import type { FilmBadge } from "../../data/types";
import type { EngineFilmState, FilmFolder } from "../bridge";
import type { RawFilmJson } from "./raw";

export function parseTitle(config: RawFilmJson, folder: FilmFolder): { title: string; year: string } {
  const rawName = config.name ?? folder.folder;
  const episode = /(?:^|[._ -])(S\d{1,2}E\d{1,3}(?:-?E\d{1,3})*)(?=[._ -]|$)/i.exec(rawName);
  const episodeLabel = episode ? episode[1].toUpperCase() : "";
  const withEpisode = (title: string) => (episodeLabel ? `${title} · ${episodeLabel}` : title);
  const fromTitle = /^(.*?)\s*\((\d{4})\)\s*$/.exec(config.title ?? "");
  if (fromTitle) return { title: withEpisode(fromTitle[1].trim()), year: fromTitle[2] };

  if (episode) {
    const prefix = rawName.slice(0, episode.index).replace(/[._ -]+$/, "");
    const yearMatch = /(?:^|[._ -])((?:19|20)\d\d)$/.exec(prefix);
    if (yearMatch) {
      return {
        title: withEpisode(prefix.slice(0, yearMatch.index).replace(/[._]+/g, " ").trim()),
        year: yearMatch[1],
      };
    }
    return { title: withEpisode(prefix.replace(/[._]+/g, " ").trim()), year: "" };
  }

  const fromName = /^(.+?)\.(\d{4})\./.exec(rawName);
  if (fromName) {
    return { title: fromName[1].replace(/\./g, " "), year: fromName[2] };
  }

  return { title: rawName, year: "" };
}

export function groupFromName(name: string): string {
  const match = /-([A-Za-z]+)(?:v\d+)?$/.exec(name);
  return match?.[1] ?? "";
}

export function sourceLabel(name: string): string {
  if (/WEB[-.]?DL/i.test(name)) return "WEB-DL";
  if (/UHD\.?BluRay/i.test(name)) return "UHD BluRay";
  if (/BluRay/i.test(name)) return "BluRay";
  return "";
}

export function buildSubtitle(state: EngineFilmState): string {
  const parts: string[] = [];
  const group = groupFromName(state.name);
  const source = sourceLabel(state.name);

  if (group) parts.push(group);
  if (state.dv) parts.push("DV P8.1");
  if (state.bake) parts.push("FEL bake");
  if (state.rc_label) parts.push(state.rc_label);
  if (source) parts.push(source);

  return parts.join(", ");
}

export function buildBadges(state: EngineFilmState, tests: boolean): FilmBadge[] {
  const badges: FilmBadge[] = [];
  const group = groupFromName(state.name);
  const source = sourceLabel(state.name);
  const height = state.height ?? 0;

  if (state.width && state.height) {
    badges.push({ label: `${state.width}×${state.height}` });
  }
  if (state.info.height && height <= 1080) badges.push({ label: "1080p", tone: "blue" });
  else if (state.info.height && height > 1080) badges.push({ label: "2160p", tone: "blue" });

  if (state.codec) badges.push({ label: state.codec });
  if (state.tier) {
    badges.push({
      label: state.tier.toLowerCase() === "compact" ? "Compact" : "Transparent",
      tone: state.tier.toLowerCase() === "compact" ? "blue" : undefined,
    });
  }
  if (source) badges.push({ label: source });
  if (state.dv) badges.push({ label: "DV P7 FEL", tone: "amber" });
  if (state.bake) badges.push({ label: "FEL bake", tone: "amber" });
  if (state.hdr && !state.dv) badges.push({ label: "HDR10" });
  if (group) badges.push({ label: group });
  if (tests) badges.push({ label: "tested" });

  return badges;
}
