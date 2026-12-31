import { useEffect, useState } from "react";
import type { Film } from "../data/types";
import { Button } from "../components/Button";
import { QualityReport } from "../components/QualityReport";
import { SettingsList } from "../components/encode/SettingsList";
import { LogTail } from "../components/LogTail";
import { ProgressBar } from "../components/ProgressBar";
import { Stepper } from "../components/Stepper";
import { readActionLog } from "../lib/bridge";
import { predictCrf, videoSizeMb } from "../lib/crfModel";
import { formatEstimate } from "../lib/encodeEstimate";
import { encodeRateLabel } from "../lib/film-mapping/encode";
import { encodedRateText, rateText } from "../lib/filmSettings";
import { cllWillBeMeasured } from "../lib/hdrInfo";
import { QUEUE_MUX_HINT } from "../lib/queue";
import { normalizeActionLog } from "../lib/logText";
import { formatClock, formatDuration, formatKbps, formatSize, formatStamp, formatThousands } from "../lib/units";

interface EncodeScreenProps {
  film: Film;
  /** Log of an encode started by this app: it also shows the steps before the encoder. */
  liveLogPath?: string;
  busy: boolean;
  blockedReason?: string;
  paused?: boolean;
  pauseBusy?: boolean;
  /** The engine continues a finished encode instead of starting over. */
  canResume: boolean;
  onPause?: () => void;
  onResume?: () => void;
  onLog: () => void;
  onStop: () => void;
  onReencode: () => void;
  /** Where the video settings are, to put them back. */
  onOpenVideo: () => void;
  /** Audio, mux and checks for the finished video. */
  onFinish: () => void;
  /** Set while another film keeps the encoder busy. */
  onQueueMux?: () => void;
}

const LOG_LINES = 8;

/** The end of the app's own log, once a second while it is shown. */
function useLiveLog(path: string | undefined): string[] | null {
  const [lines, setLines] = useState<string[] | null>(null);
  useEffect(() => {
    setLines(null);
    if (!path) return;
    let cancelled = false;
    const load = async () => {
      const text = await readActionLog(path, 120).catch(() => null);
      if (cancelled || !text) return;
      const next = normalizeActionLog(text).split("\n").filter((line) => line.trim()).slice(-LOG_LINES);
      setLines((current) => (current?.join("\n") === next.join("\n") ? current : next));
    };
    void load();
    const interval = window.setInterval(() => void load(), 1000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [path]);
  return lines;
}

interface Expected {
  kbps: number;
  sizeMb: number | null;
  qpB: number | null;
  ratio: number | null;
}

/** What the tests said about the CRF this encode really uses. */
function expectedOf(film: Film): Expected | null {
  const { crf, bitrate } = film.encode!.rate;
  if (crf !== null && film.crfModel) return predictCrf(film.crfModel, crf);
  const seconds = film.sourceInfo?.seconds;
  return bitrate !== null
    ? { kbps: bitrate, sizeMb: seconds ? videoSizeMb(bitrate, seconds) : null, qpB: null, ratio: null }
    : null;
}

const PREPARING = {
  index: "Indexing the source",
  layers: "Splitting the Dolby Vision layers",
  rpu: "Reading the Dolby Vision metadata",
  cll: "Measuring the light levels of the whole film",
} as const;

function preparingText(film: Film): string {
  const now = film.indexProgress;
  if (now) {
    const left = now.secondsLeft ? `, ${formatEstimate(now.secondsLeft)} left` : "";
    const then =
      now.kind === "cll" || !cllWillBeMeasured(film) ? "The encode starts after that." : "Then the light levels are measured, before the encode.";
    return `${PREPARING[now.kind ?? "index"]}: ${now.percent}%${left}. ${then}`;
  }
  const steps = [
    film.videoConfig?.bake ? "Splitting the Dolby Vision layers" : "Reading the source",
    cllWillBeMeasured(film) && "measuring the light levels of the whole film",
  ].filter(Boolean);
  const wait = steps.length > 1 ? "This can take hours before the first frame." : "The first frame follows after that.";
  return `${steps.join(", then ")}. ${wait}`;
}

function Facts({ items }: { items: ({ label: string; value: string; note?: string } | null)[] }) {
  return (
    <dl className="ratefacts">
      {items.map((item) =>
        item ? (
          <div key={item.label}>
            <dt>{item.label}</dt>
            <dd>{item.value}</dd>
            {item.note ? <dd className="ratefacts-note">{item.note}</dd> : null}
          </div>
        ) : null,
      )}
    </dl>
  );
}

function RunningFacts({ film, expected, paused }: { film: Film; expected: Expected | null; paused: boolean }) {
  const { frames, totalFrames, fps, kbps, sizeMb, elapsed, secondsLeft, pass } = film.encode!.progress;
  const running = film.encode!.running;
  const doneAt =
    running && !paused && secondsLeft !== null && pass !== 1 ? new Date(Date.now() + secondsLeft * 1000) : null;
  return (
    <Facts
      items={[
        running
          ? {
              label: pass === 1 ? "First pass done" : "Video done",
              value: paused ? "Paused" : doneAt ? `~${formatClock(doneAt)}` : "—",
              note: secondsLeft !== null ? `${formatDuration(secondsLeft)} left` : undefined,
            }
          : null,
        {
          label: "Bitrate so far",
          value: kbps ? formatKbps(kbps) : "—",
          note: expected ? `expected ~${formatThousands(expected.kbps)}` : undefined,
        },
        {
          label: "Size so far",
          value: sizeMb !== null ? formatSize(sizeMb) : "—",
          note: expected?.sizeMb ? `expected ~${formatSize(expected.sizeMb)}` : undefined,
        },
        { label: "Speed", value: fps ? `${fps.toFixed(fps < 10 ? 2 : 1)} fps` : "—" },
        {
          label: "Frames",
          value: formatThousands(frames),
          note: totalFrames ? `of ${formatThousands(totalFrames)}` : undefined,
        },
        elapsed !== null ? { label: "Running for", value: formatDuration(elapsed) } : null,
      ]}
    />
  );
}

/** The two ways out when the video no longer matches the settings. */
function StaleVideo({
  film,
  busy,
  blockedReason,
  onReencode,
  onOpenVideo,
}: Pick<EncodeScreenProps, "film" | "busy" | "blockedReason" | "onReencode" | "onOpenVideo">) {
  const made = encodedRateText(film);
  const now = rateText(film);
  return (
    <div className="stalevideo" role="status">
      <p>
        <b>Video settings changed after this encode.</b>
        {made !== now ? ` It was made with ${made}; the film now has ${now}.` : ""}{" "}
        {film.hasFinal ? "The final MKV still has the old video." : "Audio and mux wait until they match."} Encode it again, or put the
        settings back on Video.
      </p>
      <Button disabled={busy} onClick={onOpenVideo}>
        Open Video
      </Button>
      <Button variant="primary" disabled={busy} title={busy ? blockedReason : undefined} onClick={onReencode}>
        Encode again…
      </Button>
    </div>
  );
}

export function EncodeScreen({
  film,
  liveLogPath,
  busy,
  blockedReason,
  paused = false,
  pauseBusy = false,
  canResume,
  onPause,
  onResume,
  onLog,
  onStop,
  onReencode,
  onOpenVideo,
  onFinish,
  onQueueMux,
}: EncodeScreenProps) {
  const data = film.encode!;
  const { progress, running, interrupted } = data;
  const liveLines = useLiveLog(running ? liveLogPath : undefined);
  const expected = expectedOf(film);
  const finished = !running && !interrupted;
  const working = running || film.jobPhase === "audio" || film.jobPhase === "mux";
  const preparing = running && progress.frames === 0;
  /** Resuming would mux a video that no longer matches the film, or encode over it. */
  const stale = finished && !working && film.finalFreshness?.video_stale === true && Boolean(film.videoReady || film.hasFinal);
  const canFinish = finished && canResume && Boolean(film.videoReady) && !film.hasFinal && !stale && !busy;
  const lines = liveLines ? liveLines.map((text) => ({ text })) : progress.log.slice(-LOG_LINES);

  const title = interrupted
    ? "Encode interrupted"
    : preparing
      ? "Preparing"
      : running
        ? `Encoding${progress.pass ? `, pass ${progress.pass} of 2` : ""}`
        : film.jobPhase === "audio"
          ? "Converting audio"
          : film.jobPhase === "mux"
            ? "Muxing"
            : "Encoded";
  const when = film.encodeFinishedAt && finished ? formatStamp(film.encodeFinishedAt) : null;
  const took = finished && film.encodeResult?.elapsed ? formatDuration(film.encodeResult.elapsed) : null;

  return (
    <div className="encodebody">
      <Stepper steps={data.steps} />
      <section className="card encoderun">
        <div className="encoderun-head">
          <div>
            <h2>
              {title}
              {paused && running ? <span className="encpaused">Paused</span> : null}
            </h2>
            <div className="note">
              {[film.codec, encodeRateLabel(data.rate), when && `finished ${when}`, took && `took ${took}`]
                .filter(Boolean)
                .join(", ")}
            </div>
          </div>
          {finished || preparing ? null : <div className="encoderun-percent">{progress.percent.toFixed(1)}%</div>}
          <div className="encodeactionsrow">
            {working ? (
              <>
                {paused && onResume ? (
                  <Button variant="primary" disabled={pauseBusy} onClick={onResume}>
                    {pauseBusy ? "Resuming…" : "Resume"}
                  </Button>
                ) : onPause ? (
                  <Button disabled={pauseBusy} onClick={onPause}>
                    {pauseBusy ? "Pausing…" : "Pause"}
                  </Button>
                ) : null}
                <Button variant="danger" onClick={onStop}>
                  Cancel job
                </Button>
              </>
            ) : stale ? null : (
              <Button
                variant={interrupted ? "primary" : "default"}
                disabled={busy}
                title={busy ? blockedReason : undefined}
                onClick={onReencode}
              >
                {interrupted ? "Start encode again…" : "Encode again…"}
              </Button>
            )}
            {canFinish ? (
              <Button
                variant="primary"
                disabled={Boolean(blockedReason) && !onQueueMux}
                title={onQueueMux ? QUEUE_MUX_HINT : (blockedReason ?? "The finished video is kept (film encode --reuse-only).")}
                onClick={onQueueMux ?? onFinish}
              >
                {onQueueMux ? "Queue audio + mux" : "Resume audio + mux"}
              </Button>
            ) : null}
          </div>
        </div>

        {stale ? <StaleVideo film={film} busy={busy} blockedReason={blockedReason} onReencode={onReencode} onOpenVideo={onOpenVideo} /> : null}

        {finished ? (
          <QualityReport film={film} />
        ) : (
          <>
            <ProgressBar value={film.indexProgress && running ? film.indexProgress.percent : preparing ? (paused ? 0 : null) : progress.percent} live={running && !paused} />
            {interrupted ? (
              <div className="ratepanel-note">
                The encoder is no longer running, so the video is incomplete. An encode cannot continue from the middle: start it
                again, or run the queue.
              </div>
            ) : null}
            {preparing ? (
              <div className="ratepanel-note">
                {preparingText(film)}
              </div>
            ) : (
              <RunningFacts film={film} expected={expected} paused={paused} />
            )}
          </>
        )}
      </section>

      <div className={running ? undefined : "encodestart-grid"}>
        <section className="card encodelog">
          <div className="encodestart-head">
            <h2>Log</h2>
            <Button size="sm" variant="ghost" onClick={onLog}>
              Open full log
            </Button>
          </div>
          {lines.length ? <LogTail lines={lines} /> : <div className="note">No log lines yet.</div>}
        </section>
        {/* While it runs, Overview has them and the log gets the room. */}
        {running ? null : (
          <section className="card">
            <h2>Settings</h2>
            <SettingsList film={film} />
          </section>
        )}
      </div>
    </div>
  );
}
