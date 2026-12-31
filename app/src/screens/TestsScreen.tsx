import { useState } from "react";
import type { Film, TestRowData } from "../data/types";
import { Button } from "../components/Button";
import { EncodeActions, type EncodeQueueState } from "../components/encode/EncodeActions";
import { RatePanel } from "../components/encode/RatePanel";
import { Icon } from "../components/Icon";
import { LimitChoice } from "../components/tests/LimitChoice";
import { OtherSettings, type QuickCompareActions } from "../components/tests/OtherSettings";
import { TestRunBar, type TestMode } from "../components/tests/TestRunBar";
import { TestsTable } from "../components/tests/TestsTable";
import { isBitrateFilm, parseRate, rateDoubt, ratioAlwaysAbove, savedRate } from "../lib/batch";
import { BFRAMES_TITLE, bframesAdvice } from "../lib/film-mapping/progress";
import { encodedRate } from "../lib/filmSettings";
import { testStep } from "../lib/filmStage";
import type { SampleRequest } from "../lib/queue";
import { encodeProgress, wholePercent } from "../lib/queueEstimate";
import { formatEstimate } from "../lib/encodeEstimate";
import { keepTestDraft, testDraft } from "../lib/testDrafts";
import { sampleSize, sampleText } from "../lib/testSample";
import { filmTuneText } from "../lib/testSettings";
import { useRebasedDraft } from "../lib/rebaseDraft";

interface TestsScreenProps {
  film: Film;
  films: readonly Film[];
  busy: boolean;
  blockedReason?: string;
  autoSupported: boolean;
  sampleSupported: boolean;
  /** The engine records when the CRF was chosen. */
  rateKnown: boolean;
  queue: EncodeQueueState;
  testLog?: { live: boolean; onOpen: () => void };
  onRunTests: (value: string, variants: string[], mode: TestMode, sample?: SampleRequest) => void;
  onQueueTests: (value: string, variants: string[], mode: TestMode, sample?: SampleRequest) => void;
  /** Missing when the engine cannot compare settings on their own. */
  quick?: QuickCompareActions;
  onBuildTable: () => void;
  onOpenVsView: () => void;
  onUseCrf: (crf: string) => Promise<boolean>;
  onUseSettings: (row: TestRowData) => Promise<boolean>;
  onStartEncode: () => void;
  onQueueEncode: () => void;
  onOpenQueue: () => void;
}

/** The recommendation to begin with: the user still has to press Use CRF. */
function firstRate(film: Film, chosen: boolean): string {
  const recommended = film.crfModel?.recommended;
  return !chosen && !isBitrateFilm(film) && recommended != null ? String(recommended) : savedRate(film);
}

export function TestsScreen({
  film,
  films,
  busy,
  blockedReason,
  autoSupported,
  sampleSupported,
  rateKnown,
  queue,
  testLog,
  onRunTests,
  onQueueTests,
  quick,
  onBuildTable,
  onOpenVsView,
  onUseCrf,
  onUseSettings,
  onStartEncode,
  onQueueEncode,
  onOpenQueue,
}: TestsScreenProps) {
  const [list, setListText] = useState(() => testDraft(film.id).list ?? (film.tests?.crfInput ?? film.testCrfInput ?? "").replace(/,\s*/g, ", "));
  const setList = (next: string) => {
    keepTestDraft(film.id, { list: next });
    setListText(next);
  };
  const [saving, setSaving] = useState(false);
  const bitrate = isBitrateFilm(film);
  const tests = film.tests;
  // Without rate_set nobody knows when the CRF was chosen; do not nag then.
  const encoded = Boolean(film.videoReady || film.hasFinal);
  const chosen = bitrate || encoded || !rateKnown || rateDoubt(film) === null;
  const { draft: rate, setDraft: setRate } = useRebasedDraft(firstRate(film, chosen));
  const typed = parseRate(film, rate);
  /** What the finished video really has; film.json can hold another CRF since. */
  const made = encodedRate(film)?.crf ?? null;
  const applied = chosen && typed !== null && typed === Number(savedRate(film));
  const locked = busy || saving;
  const running = film.jobPhase === "test";
  const live = running ? encodeProgress(film) : null;
  const step = testStep(film);
  const bframesWarnings = Array.from(
    new Map(
      (tests?.rows ?? [])
        .filter((row) => !row.stale && row.bframes && row.bframes.hit > 5)
        .map((row) => {
          const info = row.bframes!;
          return [`${info.limit}:${info.hit}`, bframesAdvice(info)!] as const;
        }),
    ).values(),
  );
  const changedSettings = [...new Set((tests?.rows ?? []).flatMap((row) => row.settingsChanged ?? []))];

  const run = (work: Promise<boolean>) => {
    setSaving(true);
    void work.finally(() => setSaving(false));
  };
  const applyCrf = (crf: number) => run(onUseCrf(String(crf)));

  const settings = (
    <OtherSettings
      key={`settings-${film.id}`}
      film={film}
      quick={quick}
      crfList={list}
      disabled={locked}
      blockedReason={blockedReason ?? (queue.running ? "The queue is running." : undefined)}
      queueWorking={queue.working}
      onRunTests={onRunTests}
      onQueueTests={onQueueTests}
    />
  );
  const bar = (
    <TestRunBar
      key="bar"
      film={film}
      list={list}
      onList={setList}
      autoSupported={autoSupported}
      sampleSupported={sampleSupported}
      disabled={busy}
      blockedReason={blockedReason ?? (queue.running ? "The queue is running." : undefined)}
      queueWorking={queue.working}
      primary={!tests && !running && !encoded}
      again={Boolean(tests)}
      onRun={onRunTests}
      onQueue={onQueueTests}
    />
  );

  return (
    <div className="testsbody">
      {film.crfModel && !bitrate ? (
        <section className="card testschoice" aria-label="Choose the CRF">
          <LimitChoice
            film={film}
            crf={typed}
            disabled={locked || Boolean(queue.position)}
            onPick={(crf) => setRate(String(crf))}
          />
          <RatePanel
            film={film}
            films={films}
            value={rate}
            onChange={setRate}
            disabled={locked || Boolean(queue.position)}
            onSubmit={() => {
              if (typed !== null && !applied) applyCrf(typed);
            }}
          >
            {queue.position || (applied && !encoded) ? (
              <EncodeActions
                queue={queue}
                blockedReason={blockedReason}
                disabled={locked}
                onStart={onStartEncode}
                onQueue={onQueueEncode}
                onOpenQueue={onOpenQueue}
              />
            ) : applied && made === typed ? (
              <span className="testinuse">
                <Icon name="check" size={13} strokeWidth={2.4} />
                Used for the encode
              </span>
            ) : applied ? (
              <span className="testinuse is-waiting" title={made === null ? undefined : `The finished video has CRF ${made}.`}>
                {made === null ? "Saved" : "Saved; needs a new encode"}
              </span>
            ) : (
              <Button
                variant={encoded ? "default" : "primary"}
                disabled={locked || typed === null}
                onClick={() => {
                  if (typed !== null) applyCrf(typed);
                }}
              >
                {saving ? "Saving…" : `Use CRF ${typed ?? ""}`.trim()}
              </Button>
            )}
          </RatePanel>
        </section>
      ) : null}

      {/* First the settings and the tests, once there are results the results: the order in which they are used. */}
      {tests ? null : [settings, bar]}
      {live ? (
        <div
          className="testsprogress"
          role="progressbar"
          aria-label="Tests"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={wholePercent(live.percent)}
        >
          <span style={{ width: `${live.percent}%` }} />
        </div>
      ) : null}
      {running || testLog ? (
        <div className="testsstatus" role="status">
          {running ? (
            <span>
              {[
                live ? `${wholePercent(live.percent)}%` : "Tests are running",
                step,
                live?.remainingSeconds ? `${formatEstimate(live.remainingSeconds)} left` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
              . The table fills in when they finish.
            </span>
          ) : null}
          {testLog ? (
            <button type="button" className="linkbutton" onClick={testLog.onOpen}>
              {testLog.live ? "Show the live log" : "Show the last test log"}
            </button>
          ) : null}
        </div>
      ) : null}
      {tests ? (
        <>
          <TestsTable
            film={film}
            rows={tests.rows}
            disabled={locked || Boolean(queue.position)}
            chosen={chosen}
            onUseCrf={applyCrf}
            onUseSettings={(row) => run(onUseSettings(row))}
          />
          {bframesWarnings.length || changedSettings.length ? (
            <div className="testsbframes" role="status">
              {bframesWarnings.map((text) => (
                <div className="testsbframes-line" key={text} title={BFRAMES_TITLE}>
                  {text}
                </div>
              ))}
              {changedSettings.length ? (
                <div className="testsbframes-note">
                  Tests marked <b>old settings</b> were made with other settings than the film has now ({changedSettings.join("; ")}).
                  Rerun the tests to measure the current tune.
                </div>
              ) : null}
            </div>
          ) : null}
          {ratioAlwaysAbove(film) ? (
            <div className="testsfoot">
              <span className="note">No recommendation: the ratio stays above 1.0 at every tested CRF.</span>
            </div>
          ) : null}
          <div className="testsfoot">
            <span className="note" title={sampleText(film.testSample, film)}>
              {sampleSize(film.testSample, film)}
              {tests.rows.some((row) => row.variant && row.settings?.length) ? ` Film settings now: ${filmTuneText(film)}.` : null}
              {sampleSupported && film.testSample?.joined
                ? " This sample is from an older version and lost some frames where its scenes meet; choose “cut again” before new tests."
                : null}
            </span>
            {tests.files.length ? (
              <Button
                size="sm"
                icon={<Icon name="external" size={14} />}
                title="All tests next to the source, one tab each, on the same frames."
                onClick={onOpenVsView}
              >
                Compare in VSView
              </Button>
            ) : null}
          </div>
        </>
      ) : film.hasTests ? (
        <div className="testsempty">
          <p>There are test logs, but no table yet.</p>
          <Button disabled={locked || Boolean(blockedReason)} title={blockedReason ?? "film teste"} onClick={onBuildTable}>
            Build the table
          </Button>
        </div>
      ) : running ? null : (
        <div className="testsempty">
          <p>
            {bitrate
              ? "Tests encode short samples of this film at its bitrate and measure VMAF. The bitrate stays as it is."
              : "Tests encode short samples of this film and measure bitrate and VMAF. You choose the CRF from the results; nothing starts on its own."}
          </p>
        </div>
      )}
      {tests ? [bar, settings] : null}
    </div>
  );
}
