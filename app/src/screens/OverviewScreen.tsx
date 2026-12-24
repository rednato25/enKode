import type { Film, StepState, TabKey } from "../data/types";
import { Button } from "../components/Button";
import { SettingsList } from "../components/encode/SettingsList";
import { Icon } from "../components/Icon";
import { ProgressBar } from "../components/ProgressBar";
import { nextStep } from "../lib/filmStage";
import { audioLines, bitrateSummary, nextSentence, overviewSteps, subtitleNames } from "../lib/overview";

interface OverviewScreenProps {
  film: Film;
  /** 1-based position of the film's encode; null when it is not queued. */
  queuePosition: number | null;
  /** The engine records when the CRF was chosen. */
  rateKnown: boolean;
  onOpenTab: (tab: TabKey) => void;
  onOpenQueue: () => void;
}

const STATE_TEXT: Record<StepState, string> = {
  done: "done",
  active: "current",
  optional: "optional",
  pending: "to do",
};

function StepMark({ state }: { state: StepState }) {
  return (
    <span className={`stepmark ${state}`} aria-hidden="true">
      {state === "done" ? <Icon name="check" size={12} strokeWidth={2.6} /> : null}
    </span>
  );
}

/** A status page: where the film is, the one next step, and what it is made of. */
export function OverviewScreen({ film, queuePosition, rateKnown, onOpenTab, onOpenQueue }: OverviewScreenProps) {
  const next = nextStep(film, { place: queuePosition ? { encode: queuePosition } : undefined, rateKnown });
  const bitrate = bitrateSummary(film);
  const audio = audioLines(film);
  const running = film.jobPhase === "encode" && film.encode?.running ? film.encode.progress.percent : null;
  return (
    <div className="overview">
      <div className="overviewnext">
        <p>{nextSentence(film, queuePosition, rateKnown)}</p>
        {next ? (
          <Button
            variant={next.quiet ? "default" : "primary"}
            onClick={() => (next.target === "queue" ? onOpenQueue() : onOpenTab(next.target))}
          >
            {next.target === "queue" ? "Open queue" : next.label}
          </Button>
        ) : null}
        {running !== null ? <ProgressBar value={running} /> : null}
      </div>

      <div className="overviewgrid">
        <section className="card">
          <h2>Progress</h2>
          <ul className="overviewsteps">
            {overviewSteps(film).map((step) => (
              <li key={step.key}>
                <button type="button" onClick={() => onOpenTab(step.key)}>
                  <StepMark state={step.state} />
                  <span className="overviewstep-label">
                    {step.label}
                    <span className="sr-only">, {STATE_TEXT[step.state]}</span>
                  </span>
                  <span className="overviewstep-detail">{step.detail}</span>
                  <Icon name="chevron" size={13} />
                </button>
              </li>
            ))}
          </ul>
        </section>

        <div className="overviewcol">
          <section className="card">
            <div className="overviewhead">
              <h2>Settings</h2>
              <button type="button" className="linkbutton" onClick={() => onOpenTab("video")}>
                Change
              </button>
            </div>
            <SettingsList film={film} />
            {bitrate.length ? (
              <p className="overviewbitrate">
                {bitrate.map(({ label, value }) => (
                  <span key={label}>
                    {label} <b>{value}</b>
                  </span>
                ))}
              </p>
            ) : null}
          </section>

          <section className="card">
            <div className="overviewhead">
              <h2>Tracks</h2>
              <button type="button" className="linkbutton" onClick={() => onOpenTab("audio")}>
                Audio
              </button>
              <button type="button" className="linkbutton" onClick={() => onOpenTab("subtitles")}>
                Subtitles
              </button>
            </div>
            <ul className="overviewtracks">
              {audio.map((track, index) => (
                <li key={index}>
                  <span title={track.name}>{track.name}</span>
                  <small>{track.detail}</small>
                </li>
              ))}
              {audio.length ? null : <li>No audio</li>}
            </ul>
            <p className="overviewsubs">
              <b>Subtitles</b> {subtitleNames(film)}
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
