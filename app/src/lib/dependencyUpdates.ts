import { httpGetJson, type ToolProbeResult } from "./bridge";
import { compareVersions, type DependencyDefinition, type NewestTag } from "./dependencies";

export interface DependencyStatus {
  def: DependencyDefinition;
  results: ToolProbeResult[];
  ok: boolean;
  version: string;
}

export interface GithubRelease {
  tag: string;
  assets: { name: string; url: string; sha256?: string }[];
}

export type UpdateState =
  | { status: "checking" }
  | { status: "current"; latest: string }
  /** manual: only the download page is known. */
  | { status: "available"; latest: string; current: string; manual: boolean }
  | { status: "untracked"; latest: string }
  | { status: "manual"; text: string }
  | { status: "error"; message: string };

const LATEST_CACHE_MS = 30 * 60 * 1000;
const githubCache = new Map<string, { value: GithubRelease; at: number }>();
const pypiCache = new Map<string, { value: string; at: number }>();

/** For tests: ask again. */
export function resetReleaseCache(): void {
  githubCache.clear();
  pypiCache.clear();
  tagCache.clear();
}

export function manualUpdateState(def: DependencyDefinition): UpdateState {
  return {
    status: "manual",
    text: def.link
      ? "Update it by hand from the project page."
      : "Private copy. Set its path by hand.",
  };
}

export function updateVersion(
  def: DependencyDefinition,
  status: DependencyStatus,
  trackedVersion?: string,
): string {
  if (!status.ok) return "";
  const match = (def.update?.versionPattern ?? def.newestTag?.installed)?.exec(status.version);
  if (match?.[1]) return match[1];
  if (hasVersionNumber(status.version)) return status.version;
  return trackedVersion ?? "";
}

export function latestLabel(def: DependencyDefinition, latest: string): string {
  if (def.id === "vapoursynth") return `R${latest}`;
  return latest;
}

export function currentLabel(
  def: DependencyDefinition,
  status: DependencyStatus,
  current: string,
): string {
  if (def.id === "vapoursynth") return `R${current}`;
  if (def.update?.versionPattern) return current;
  return status.version;
}

export function partOk(result: ToolProbeResult | undefined, kind: "file" | "dir"): boolean {
  if (!result) return false;
  return kind === "dir" ? result.isDir : result.isFile;
}

export function hasVersionNumber(value: string): boolean {
  return /\d/.test(value);
}

export async function fetchGithubRelease(repo: string, force = false): Promise<GithubRelease> {
  const cached = githubCache.get(repo);
  if (!force && cached && Date.now() - cached.at < LATEST_CACHE_MS) return cached.value;
  const raw = await httpGetJson(`https://api.github.com/repos/${repo}/releases/latest`);
  const data = JSON.parse(raw) as {
    tag_name?: string;
    name?: string;
    assets?: { name?: string; browser_download_url?: string; digest?: string | null }[];
  };
  const tag = (data.tag_name ?? data.name ?? "").trim();
  if (!tag) throw new Error(`No release found for ${repo}.`);
  const assets = (data.assets ?? []).flatMap((asset) =>
    asset.name && asset.browser_download_url
      ? [
          {
            name: asset.name,
            url: asset.browser_download_url,
            sha256: /^sha256:([0-9a-f]{64})$/i.exec(asset.digest ?? "")?.[1],
          },
        ]
      : [],
  );
  const release = { tag, assets };
  githubCache.set(repo, { value: release, at: Date.now() });
  return release;
}

const tagCache = new Map<string, { value: string; at: number }>();

/** The highest version among the tags of a project whose builds enKode does not install. */
export async function fetchNewestTag({ url, pattern }: NewestTag, force = false): Promise<string> {
  const cached = tagCache.get(url);
  if (!force && cached && Date.now() - cached.at < LATEST_CACHE_MS) return cached.value;
  const found = [...(await httpGetJson(url)).matchAll(pattern)].map((match) => match[1]);
  const newest = found.sort((a, b) => compareVersions(b, a))[0];
  if (!newest) throw new Error("No version found.");
  tagCache.set(url, { value: newest, at: Date.now() });
  return newest;
}

export async function fetchPypiVersion(pkg: string, force = false): Promise<string> {
  const cached = pypiCache.get(pkg);
  if (!force && cached && Date.now() - cached.at < LATEST_CACHE_MS) return cached.value;
  const raw = await httpGetJson(`https://pypi.org/pypi/${pkg}/json`);
  const data = JSON.parse(raw) as { info?: { version?: string } };
  const version = data.info?.version?.trim();
  if (!version) throw new Error(`No version found for ${pkg} on PyPI.`);
  pypiCache.set(pkg, { value: version, at: Date.now() });
  return version;
}
