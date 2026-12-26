import { useEffect, useState } from "react";
import type { Film } from "../data/types";
import { Button } from "../components/Button";
import { BframesHint } from "../components/BframesHint";
import { SettingsList } from "../components/encode/SettingsList";
import { LogTail } from "../components/LogTail";
import { ProgressBar } from "../components/ProgressBar";
import { Stepper } from "../components/Stepper";
import { readActionLog } from "../lib/bridge";
import { predictCrf, videoSizeMb } from "../lib/crfModel";
import { encodeRateLabel } from "../lib/film-mapping/encode";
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

function preparingText(film: Film): string {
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

/** Predicted next to actual, so the next film's CRF is easier to choose. */
function ResultTable({ film, expected }: { film: Film; expected: Expected | null }) {
  const { kbps, sizeMb } = film.encode!.progress;
  const qpB = film.encodeResult?.qpB ?? null;
  const ratio = kbps && qpB ? kbps / 1000 / qpB : null;
  const source = film.crfModel?.srcKbps ?? film.tests?.bitrate?.sourceKbps;
  const off = expected && kbps ? (kbps / expected.kbps - 1) * 100 : null;
  const rows: { label: string; actual: string; predicted: string }[] = [
    {
      label: "Bitrate",
      actual: formatKbps(kbps) + (source ? `, ${Math.round((kbps / source) * 100)}% of the source` : ""),
      predicted: expected ? `~${formatKbps(expected.kbps)}` : "—",
    },
    {
      label: "Video size",
      actual: sizeMb !== null ? formatSize(sizeMb) : "—",
      predicted: expected?.sizeMb ? `~${formatSize(expected.sizeMb)}` : "—",
    },
    {
      label: "QP of B-frames",
      actual: qpB !== null ? qpB.toFixed(2) : "—",
      predicted: expected?.qpB ? `~${expected.qpB.toFixed(1)}` : "—",
    },
    {
      label: "Ratio",
      actual: ratio !== null ? ratio.toFixed(2) : "—",
      predicted: expected?.ratio ? `~${expected.ratio.toFixed(2)}` : "—",
    },
  ];
  return (
    <>
      <table className="resulttable">
        <thead>
          <tr>
            <th scope="col">
              <span className="sr-only">Value</span>
            </th>
            <th scope="col">Encode</th>
            {expected ? <th scope="col">Tests predicted</th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label}>
              <th scope="row">{row.label}</th>
              <td>{row.actual}</td>
              {expected ? <td>{row.predicted}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>
      {off !== null && Math.abs(off) >= 1 ? (
        <div className="ratepanel-note">
          The bitrate came out {Math.abs(off).toFixed(0)}% {off > 0 ? "higher" : "lower"} than the tests said.
        </div>
      ) : null}
      <BframesHint film={film} className="ratepanel-note" />
    </>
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
  const canFinish = finished && canResume && Boolean(film.videoReady) && !film.hasFinal && !busy;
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
            ) : (
              <Button disabled={busy} title={busy ? blockedReason : undefined} onClick={onReencode}>
                {interrupted ? "Start again…" : "Encode again…"}
              </Button>
            )}
            {canFinish ? (
              <Button
                variant="primary"
                disabled={Boolean(blockedReason) && !onQueueMux}
                title={onQueueMux ? QUEUE_MUX_HINT : (blockedReason ?? "The finished video is kept (film encode).")}
                onClick={onQueueMux ?? onFinish}
              >
                {onQueueMux ? "Queue audio + mux" : "Resume audio + mux"}
              </Button>
            ) : null}
          </div>
        </div>

        {finished ? (
          <ResultTable film={film} expected={expected} />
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
                {film.indexProgress ? `Indexing the source: ${film.indexProgress.percent}%. This is done once per source.` : preparingText(film)}
              </div>
            ) : (
              <RunningFacts film={film} expected={expected} paused={paused} />
            )}
          </>
        )}
      </section>

      <div className="encodestart-grid">
        <section className="card encodelog">
          <div className="encodestart-head">
            <h2>Log</h2>
            <Button size="sm" variant="ghost" onClick={onLog}>
              Open full log
            </Button>
          </div>
          {lines.length ? <LogTail lines={lines} /> : <div className="note">No log lines yet.</div>}
        </section>
        <section className="card">
          <h2>Settings</h2>
          <SettingsList film={film} />
        </section>
      </div>
    </div>
  );
}
