import { describe, expect, it } from "vitest";
import type { Film } from "../../data/types";
import { dependencyDefinitions, dependencyGroups } from "../dependencies";
import { normalizePath } from "../engine";
import {
  automaticUpdateUnavailableReason,
  getPlatformCapabilities,
  joinPath,
  normalizePlatform,
  platformFromUserAgent,
} from "../platform";
import { resolveQueueFilm } from "../queue";
import type { BridgeSettings } from "../settings";
import { buildToolPathsPayload } from "../toolPaths";
import { pathUnderRoot } from "../workspacePolling";

const windowsSettings: BridgeSettings = {
  workDir: String.raw`D:\films\_work`,
  toolsDir: String.raw`D:\films\_tools`,
  filmPy: String.raw`D:\films\_tools\film.py`,
  python: String.raw`C:\Python\python.exe`,
  vsview: String.raw`C:\Python\Scripts\vsview.exe`,
  notifications: true,
  tmdbApiKey: "",
  tvdbApiKey: "",
};

const linuxSettings: BridgeSettings = {
  workDir: "/home/me/enKode/work",
  toolsDir: "/home/me/enKode/tools",
  filmPy: "/home/me/enKode/tools/film.py",
  python: "/home/me/enKode/tools/.venv/bin/python",
  vsview: "/home/me/.local/bin/vsview",
  notifications: true,
  tmdbApiKey: "",
  tvdbApiKey: "",
};

describe("native path joining", () => {
  it("keeps Windows paths and separators intact", () => {
    expect(joinPath(String.raw`D:\films\_work`, "Film", "video.vpy")).toBe(
      String.raw`D:\films\_work\Film\video.vpy`,
    );
    expect(joinPath("D:\\films\\_work\\", "video.vpy")).toBe(
      "D:\\films\\_work\\video.vpy",
    );
    expect(joinPath("C:\\", "Film")).toBe("C:\\Film");
  });

  it("builds POSIX paths without introducing backslashes", () => {
    expect(joinPath("/home/me/work", "Film", "tests/compare.vpy")).toBe(
      "/home/me/work/Film/tests/compare.vpy",
    );
    expect(joinPath("/home/me/work/", "/Film/")).toBe("/home/me/work/Film");
    expect(joinPath("/", "Film")).toBe("/Film");
    expect(joinPath("", "Film", "video.vpy")).toBe("Film/video.vpy");
  });

  it("matches film files under a POSIX work root", () => {
    expect(pathUnderRoot("/home/me/work/Film/logs/a.log", "/home/me/work")).toBe(true);
    expect(pathUnderRoot("/home/me/work", "/home/me/work")).toBe(true);
    expect(pathUnderRoot("/home/me/work-other/Film", "/home/me/work")).toBe(false);
    expect(pathUnderRoot("/home/me/work/film", "/home/me/work/Film")).toBe(false);
  });

  it("keeps POSIX path identity case-sensitive and Windows identity case-insensitive", () => {
    expect(normalizePath("/home/me/work/Film/")).toBe("\\home\\me\\work\\Film");
    expect(normalizePath("D:/Films/_work/Film/")).toBe("d:\\films\\_work\\film");
    const films = [
      { id: "Film", path: "/home/me/work/Film", title: "Upper" },
      { id: "film", path: "/home/me/work/film", title: "Lower" },
    ] as Film[];
    expect(resolveQueueFilm("/home/me/work/Film", films)?.title).toBe("Upper");
    expect(resolveQueueFilm("/home/me/work/film", films)?.title).toBe("Lower");
  });
});

describe("runtime platform", () => {
  it("normalizes backend values and desktop user agents", () => {
    expect(normalizePlatform("win32")).toBe("windows");
    expect(normalizePlatform("linux")).toBe("linux");
    expect(platformFromUserAgent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15")).toBe(
      "linux",
    );
    expect(platformFromUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("windows");
  });

  it("only advertises integrations that are implemented for the platform", () => {
    expect(getPlatformCapabilities("windows")).toEqual({
      automaticAppUpdates: true,
      automaticToolUpdates: true,
      sourceCompare: true,
    });
    expect(getPlatformCapabilities("linux")).toEqual({
      automaticAppUpdates: false,
      automaticToolUpdates: false,
      sourceCompare: true,
    });
    expect(automaticUpdateUnavailableReason("windows")).toBeNull();
    expect(automaticUpdateUnavailableReason("linux")).toContain("release page");
  });
});

describe("dependency definitions per platform", () => {
  it("uses Linux binaries, POSIX paths and no Windows download recipes on Linux", () => {
    const defs = dependencyDefinitions(linuxSettings, {}, "linux");
    const byId = new Map(defs.map((def) => [def.id, def]));

    expect(byId.get("ffmpeg")?.parts.map((part) => part.path)).toEqual([
      "/home/me/enKode/tools/audio/ffmpeg",
      "/home/me/enKode/tools/audio/ffprobe",
    ]);
    expect(byId.get("mkvtoolnix")?.parts.map((part) => part.path)).toEqual([
      "/usr/bin/mkvmerge",
      "/usr/bin/mkvextract",
      "/usr/bin/mkvpropedit",
    ]);
    expect(byId.get("vapoursynth")?.parts[0].path).toBe(
      "/home/me/enKode/tools/.venv/bin/vspipe",
    );
    expect(byId.get("vapoursynth")?.parts.map((part) => part.path)).toEqual([
      "/home/me/enKode/tools/.venv/bin/vspipe",
      "/home/me/enKode/tools/.venv/bin/python",
      "/home/me/enKode/tools/vsplugins/libvsscript.so",
    ]);
    expect(byId.get("vapoursynth")?.override?.key).toBe("vsscript");
    expect(byId.get("vapoursynth")?.parts[2].optional).toBe(true);
    expect(byId.get("vsplugins")?.override?.key).toBe("vsplugins_dir");
    expect(byId.get("vsplugins")?.parts[0]).toEqual({
      path: "/home/me/enKode/tools/vsplugins",
      args: [],
      kind: "dir",
    });
    expect(byId.get("bestsource")?.override?.defaultValue).toBe(
      "/home/me/enKode/tools/vsplugins/libbestsource.so",
    );
    expect(byId.get("x265")?.override?.defaultValue).toBe(
      "/home/me/enKode/tools/bin/x265",
    );
    expect(defs.every((def) => def.update === undefined)).toBe(true);
    expect(
      defs.every((def) =>
        def.parts.every((part) => !part.path.includes("\\") && !/\.exe$/i.test(part.path)),
      ),
    ).toBe(true);
    expect(dependencyGroups("linux").find((group) => group.id === "encoders")?.note).toContain(
      "Windows-only",
    );
  });

  it("honours path overrides on Linux", () => {
    const defs = dependencyDefinitions(
      linuxSettings,
      {
        ffmpeg_bin: "/opt/ffmpeg/bin",
        x265: "/opt/x265/x265",
        vsplugins_dir: "/opt/vs/plugins",
        vsscript: "/opt/vs/libvsscript.so",
      },
      "linux",
    );
    const byId = new Map(defs.map((def) => [def.id, def]));
    expect(byId.get("ffmpeg")?.parts[0].path).toBe("/opt/ffmpeg/bin/ffmpeg");
    expect(byId.get("x265")?.parts[0].path).toBe("/opt/x265/x265");
    expect(byId.get("libvs_placebo")?.parts[0].path).toBe("/opt/vs/plugins/libvs_placebo.so");
    expect(byId.get("vapoursynth")?.parts[2].path).toBe("/opt/vs/libvsscript.so");
  });

  it("keeps the existing Windows paths and automatic update recipes", () => {
    const defs = dependencyDefinitions(windowsSettings, {}, "windows");
    const byId = new Map(defs.map((def) => [def.id, def]));
    expect(byId.get("ffmpeg")?.parts[0].path).toMatch(/\\ffmpeg\.exe$/);
    expect(byId.get("x265")?.parts[0].path).toBe("D:\\films\\_tools\\bin\\x265.exe");
    expect(byId.get("x265")?.update).toBeDefined();
    expect(byId.get("vapoursynth")?.update?.provider).toBe("pip");
    expect(byId.get("vapoursynth")?.parts[2].path).toBe(
      "C:\\Python\\Lib\\site-packages\\vapoursynth\\vsscript.dll",
    );
    expect(byId.get("vapoursynth")?.override?.key).toBe("vsscript");
    expect(byId.get("vapoursynth")?.parts[2].optional).toBe(true);
    expect(byId.get("vsplugins")).toBeUndefined();
    expect(byId.get("bestsource")?.parts[0].path).toContain("libbestsource.dll");
  });

  it("writes the configured work folder to tool_paths.json", () => {
    const payload = JSON.parse(
      buildToolPathsPayload(linuxSettings, { vsscript: "/opt/vs/libvsscript.so" }),
    ) as Record<string, string>;
    expect(payload.work_dir).toBe("/home/me/enKode/work");
    expect(payload.tools_dir).toBe("/home/me/enKode/tools");
    expect(payload.python).toBe("/home/me/enKode/tools/.venv/bin/python");
    expect(payload.vsscript).toBe("/opt/vs/libvsscript.so");
  });
});
