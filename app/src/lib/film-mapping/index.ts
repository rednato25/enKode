import type { AudioTrackData, Film, PillTone, SubtitleTrackData, VideoConfig } from "../../data/types";
import type { EngineFilmState, EngineJob, FilmBundle, FilmFolder } from "../bridge";
import { parseCompareHistory } from "../compareUpdate";
import { parseDeinterlace, parseInterlaceScan } from "../deinterlace";
import { normalizeTestCrfInput } from "../testCrfDefaults";
import { crfModelFor, filmSeconds } from "./crf";
import { encodeDataFromLive, encodeResult } from "./encode";
import { parseFinalVerify, parseFinalVmaf, slowPicsLinksFromConfig } from "./final";
import { formatDecimal } from "./format";
import { buildBadges, buildSubtitle, groupFromName, parseTitle } from "./identity";
import { jobPhaseForFilm, phaseLabel } from "./jobs";
import { parseJsonc, type JobPhase, type RawAudio, type RawEncodeJson, type RawFilmJson } from "./raw";
import { bframesAdvice, parseBframes } from "./progress";
import { parseIndexProgress, parseTestProgress, parseTests } from "./tests";
import { checklistItemsFromState, nextLabelFor, nextTabFor, statusFromNext, workflowFromChecklist } from "./workflow";

function shimLogForTrack(
  bundle: FilmBundle,
  item: RawAudio,
  index: number,
): string | undefined {
  const base =
    (item.file ?? "").split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") ||
    String(index + 1).padStart(2, "0");
  const log = `${base}.shim.log`;
  return bundle.audioFiles.includes(log) ? `audio/${log}` : undefined;
}

export function mapLiveFilm(
  folder: FilmFolder,
  bundle: FilmBundle,
  filmState: EngineFilmState,
  jobs: EngineJob[],
  now = Date.now(),
  overridePhase: JobPhase | null = null,
): Film {
  if (!bundle.filmJson) {
    throw new Error(`film.json is missing from ${folder.folder}`);
  }
  const config = parseJsonc<RawFilmJson>(bundle.filmJson);
  if (!config) {
    throw new Error(`film.json cannot be read for ${folder.folder}`);
  }
  const encodeJson = bundle.encodeJson ? parseJsonc<RawEncodeJson>(bundle.encodeJson) : null;
  const checklist = new Map<string, boolean>(Object.entries(filmState.checklist));
  const checklistItems = checklistItemsFromState(filmState);
  const activePhase = overridePhase ?? jobPhaseForFilm(jobs, folder, filmState);
  const { title, year } = parseTitle(config, folder);
  const nextInfo = statusFromNext(filmState.next_key, Boolean(checklist.get("test")));
  const tests = parseTests(bundle, filmState.source_kbps);
  const bframes = filmState.codec === "x264" ? parseBframes(bundle.x264LogTail) : undefined;
  const finalName = `${filmState.name || config.name || folder.folder}.mkv`;
  const finalExists = filmState.encode.final;
  const hasTestLogs = filmState.tests.logs.length > 0;
  const hasTests = filmState.tests.has_results || hasTestLogs || Boolean(tests);
  const hasEncode =
    activePhase === "encode" ||
    activePhase === "audio" ||
    activePhase === "mux" ||
    filmState.encode.running ||
    filmState.encode.video_ready ||
    filmState.encode.final ||
    Boolean(filmState.encode.finished);
  const encode = hasEncode
    ? encodeDataFromLive(config, bundle, encodeJson, filmState, activePhase, now)
    : undefined;
  const rawTags = config.tags ?? {};
  const tagValue = (key: string) => {
    const value = rawTags[key];
    return typeof value === "string" ? value : undefined;
  };
  const rawVideo = config.video ?? {};
  const tier =
    filmState.tier === "compact" || filmState.tier === "transparent"
      ? filmState.tier
      : undefined;
  const tune: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(rawVideo.tune ?? {})) {
    if (typeof value === "string" || typeof value === "number") tune[key] = value;
  }
  const videoConfig: VideoConfig = {
    crop: Array.isArray(filmState.crop)
      ? filmState.crop.slice(0, 4)
      : Array.isArray(rawVideo.crop)
        ? rawVideo.crop.slice(0, 4)
        : [0, 0, 0, 0],
    width: Number(filmState.width ?? rawVideo.width ?? 0),
    height: Number(filmState.height ?? rawVideo.height ?? 0),
    resize: rawVideo.resize ?? "Spline36",
    rc: filmState.rc === "2pass" ? "2pass" : "crf",
    bitrate: filmState.bitrate ?? rawVideo.bitrate ?? null,
    crf: filmState.crf ?? rawVideo.crf ?? null,
    preset: filmState.preset ?? rawVideo.preset ?? "veryslow",
    bake: filmState.bake,
    max_cll: rawVideo.max_cll ?? "",
    max_cll_from: rawVideo.max_cll_from,
    dither: rawVideo.dither ?? "error_diffusion",
    measure_cll: Boolean(rawVideo.measure_cll),
    cll_mode:
      rawVideo.cll_mode === "source"
        ? "source"
        : rawVideo.cll_mode === "full" || (!rawVideo.cll_mode && rawVideo.measure_cll)
          ? "full"
          : "off",
    x265_extra: rawVideo.x265_extra ?? "",
    deinterlace: parseDeinterlace(rawVideo.filters?.deinterlace),
    interlaceScan: parseInterlaceScan(config.interlace_scan),
    cropFrom: rawVideo.crop_from,
    cropScan: Array.isArray(config.crop_scan?.crop)
      ? { crop: config.crop_scan.crop, notes: (config.crop_scan.notes ?? []).map(String) }
      : null,
    edges: Array.isArray(rawVideo.filters?.edges)
      ? rawVideo.filters.edges.filter((line): line is string => typeof line === "string")
      : [],
    edgeRanges: (Array.isArray(rawVideo.filters?.edge_ranges) ? rawVideo.filters.edge_ranges : []).map((range) => ({
      from: Number(range.from ?? 0),
      to: Number(range.to ?? 0),
      lines: Array.isArray(range.lines) ? range.lines.map(String) : [],
      auto: Boolean(range.auto),
    })),
    tune,
  };
  const sourceInfo = {
    width: Number(filmState.info.width ?? config.info?.width ?? 0),
    height: Number(filmState.info.height ?? config.info?.height ?? 0),
    fps: filmState.info.fps ?? config.info?.fps,
    frames: filmState.info.frames ?? config.info?.frames ?? undefined,
    dvProfile: config.info?.dv_profile ?? null,
    dvEl: config.info?.dv_el ?? null,
    hdr10plus: Boolean(config.info?.hdr10plus),
    transfer: config.info?.transfer,
    seconds: filmSeconds(filmState, config),
  };
  const planTestInput = normalizeTestCrfInput(
    /^\s*film test\s+([\d.,\s]+)/im.exec(bundle.planTxt ?? "")?.[1]?.trim(),
  );
  const testCrfInput =
    planTestInput ??
    (filmState.crf !== null && filmState.crf !== undefined
      ? formatDecimal(filmState.crf, 1)
      : "");
  const encodeInterrupted = filmState.encode.running && activePhase !== "encode";
  const statusText = activePhase
    ? `${phaseLabel(activePhase)}${activePhase === "encode" && encode?.progress.percent ? `, ${encode.progress.percent.toFixed(0)}%` : ""}`
    : encodeInterrupted
      ? "Encode interrupted"
      : nextInfo.status;
  const statusTone: PillTone = activePhase ? "run" : encodeInterrupted ? "neutral" : nextInfo.statusTone;
  const finished = activePhase ? false : encodeInterrupted ? false : nextInfo.finished;

  const subs: SubtitleTrackData[] = (config.subs ?? []).map((item, index) => ({
    index,
    file: item.file ?? "",
    lang: item.lang ?? "",
    name: item.name ?? "",
    default: Boolean(item.default),
    forced: Boolean(item.forced),
    enabled: item.enabled !== false,
    codec: item.codec,
    srcId: item.src_id,
    origin: item.origin,
  }));
  const subtitleFiles = bundle.subtitleFiles.filter((file) =>
    /\.(srt|ass|ssa|vtt|sup)$/i.test(file),
  );
  const audio: AudioTrackData[] = (config.audio ?? []).map((item, index) => ({
    index,
    track: item.track ?? index,
    stream: item.stream,
    src: item.src ?? "",
    label: item.label ?? "",
    title: item.title ?? "",
    lang: item.lang ?? "",
    channels: item.channels,
    bits: item.bits,
    commentary: Boolean(item.commentary),
    default: Boolean(item.default),
    action: item.action ?? "",
    engine: item.engine ?? "",
    fmt: item.fmt ?? "",
    bitrate: Number(item.bitrate ?? 0),
    downmix: item.downmix ?? "",
    layout: item.layout ?? "",
    suffix: item.suffix ?? "",
    mkvName: item.mkv_name ?? "",
    desc: item.desc ?? "",
    file: item.file ?? "",
    done: Boolean(item.done),
    delayMs: item.delay_ms ?? item.added_from?.delay_ms ?? 0,
    shimLog: shimLogForTrack(bundle, item, index),
    addedFrom: item.added_from?.file
      ? {
          file: item.added_from.file,
          track: item.added_from.track ?? 0,
          name: item.added_from.name ?? item.added_from.file.split(/[\\/]/).pop() ?? item.added_from.file,
          delayMs: item.added_from.delay_ms ?? 0,
        }
      : undefined,
  }));
  const subtitleCountValue =
    (config.subs ?? []).length || bundle.subtitleFiles.filter((file) => /\.(srt|ass|sup|pgs)$/i.test(file)).length;
  const subtitleEnabledCount = subs.filter((track) => track.enabled).length;
  const audioIncludedCount = audio.filter((track) => track.engine !== "skip" && Boolean(track.file)).length;
  const nextKey = filmState.next_key;
  const nextTab = nextTabFor(nextKey);
  const nextLabel = nextLabelFor(nextKey, filmState, rawVideo);
  const workflow = workflowFromChecklist(
    checklist,
    checklistItems,
    activePhase,
    nextKey,
    subtitleCountValue,
    subtitleEnabledCount,
  );

  return {
    id: folder.folder,
    path: folder.path,
    modified: folder.modified,
    jobPhase: activePhase ?? undefined,
    testFiles: bundle.testFiles,
    checklist: checklistItems,
    workflow,
    nextAction: filmState.next || undefined,
    nextKey,
    nextTab,
    nextLabel,
    planTxt: bundle.planTxt ?? undefined,
    descriptionTxt: bundle.descriptionTxt ?? undefined,
    descriptionPrevTxt: bundle.descriptionPrevTxt ?? undefined,
    finalFreshness: filmState.final_freshness,
    finalVerify: parseFinalVerify(bundle.finalVerifyJson),
    finalVmaf: parseFinalVmaf(bundle.finalVmafJson),
    progressLog: bundle.progressLog,
    testsVmafFiles: filmState.tests.vmaf ?? [],
    compare: filmState.compare
      ? {
          baked: Boolean(filmState.compare.baked),
          extra: Array.isArray(filmState.compare.extra)
            ? filmState.compare.extra.filter((line): line is string => typeof line === "string")
            : [],
          labels: filmState.compare.labels !== false,
        }
      : undefined,
    compareHistory: parseCompareHistory(filmState.compare_history),
    slowPicsLinks: slowPicsLinksFromConfig(config.links),
    layerReady: bundle.rootFiles.includes("el.hevc"),
    plotFiles: bundle.rootFiles.filter((file) => /^plot.*\.png$/i.test(file)),
    title,
    year,
    codec: filmState.codec === "x265" ? "x265" : "x264",
    subtitle: buildSubtitle(filmState),
    status: statusText,
    statusTone,
    section: finished ? "finished" : "working",
    steps: workflow.map((step) => step.state),
    release: filmState.name || config.name || folder.folder,
    badges: buildBadges(filmState, hasTestLogs),
    headerStatus: activePhase
      ? { label: phaseLabel(activePhase), tone: statusTone }
      : encodeInterrupted
        ? { label: "Interrupted", tone: "neutral" }
        : nextInfo.headerStatus,
    audioCount: filmState.audio.total,
    audioIncludedCount,
    audioNeeded: filmState.audio.needed,
    audioDone: filmState.audio.done,
    videoReady: filmState.encode.video_ready,
    subtitleCount: subtitleCountValue,
    subtitleEnabledCount,
    defaultTab: nextTab ?? "overview",
    hasFinal: finalExists,
    finalName,
    movedFinal: filmState.moved_final ?? undefined,
    createdAt: config.created ?? filmState.created ?? undefined,
    encodeFinishedAt: filmState.encode.finished ?? undefined,
    hasTests,
    testCrfInput,
    hasHdr: Boolean(filmState.hdr || filmState.dv || config.info?.hdr10plus),
    encodeRc: videoConfig.rc,
    encodeCrf: videoConfig.crf,
    encodeBitrate: videoConfig.bitrate,
    encodeKbps: filmState.encode.stats?.kbps,
    indexProgress: activePhase === "encode" ? parseIndexProgress(bundle.prepareJson) : undefined,
    testProgress: activePhase === "test" ? parseTestProgress(bundle.testsProgressJson) : undefined,
    testSample: filmState.tests.sample ?? undefined,
    quickCompare: filmState.tests.quick ?? undefined,
    crfModel: crfModelFor(bundle, filmState, config, tests),
    rateSet: filmState.rate_set ?? null,
    testsAt: filmState.tests.at ?? null,
    encodeResult: encodeResult(encodeJson, filmState),
    bframesHint: bframesAdvice(bframes),
    bframes,
    tier,
    group: groupFromName(config.name ?? folder.folder),
    containerTitle: config.title ?? "",
    chapters: config.chapters ?? true,
    hasChaptersFile: bundle.rootFiles.some((file) => file.toLowerCase() === "chapters.xml"),
    subsPolicyPgs: Boolean(config.subs_policy?.pgs),
    subsAuto: config.subs_auto ?? true,
    isP7Fel:
      config.info?.dv_profile === 7 &&
      String(config.info?.dv_el ?? "").toUpperCase() === "FEL",
    sourcePath: config.source,
    videoConfig,
    sourceInfo,
    sourceKbps: filmState.source_kbps ?? null,
    defaultTune: Object.fromEntries(Object.entries(filmState.default_tune ?? {}).map(([key, value]) => [key, String(value)])),
    audio,
    audioFiles: bundle.audioFiles,
    subs,
    subtitleFiles,
    tags: {
      imdb: tagValue("imdb"),
      tmdb: tagValue("tmdb"),
      tvdb: tagValue("tvdb"),
    },
    tests: tests ?? undefined,
    encode,
  };
}
