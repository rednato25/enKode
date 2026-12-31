import { versionIsCurrent } from "./dependencies";

/**
 * The versions whole films were made with, from remux to release. A newer one still has its own test after an
 * update; this only says that nobody has made a film with it yet. Renew it with a release of enKode.
 */
export const TESTED_TOOLS: Readonly<Record<string, string>> = {
  x264: "0.165.3223+44",
  x265: "4.3+22+73",
  vapoursynth: "82",
  vsview: "0.17.1",
  deew: "5.10.0",
  dee_shim: "0.6.0",
  truehdd: "0.8.0",
  flac: "1.5.0",
  dovi: "2.3.5",
  hdr10plus: "1.7.2",
};

export function isUntested(id: string, version: string): boolean {
  const tested = TESTED_TOOLS[id];
  return Boolean(tested) && !versionIsCurrent(version, tested);
}
