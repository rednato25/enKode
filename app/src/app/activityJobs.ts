import type { Film } from "../data/types";
import type { EngineJob } from "../lib/bridge";
import { phaseText, testStep } from "../lib/filmStage";
import { isQueueRunnerJob } from "../lib/queue";
import { encodeProgress } from "../lib/queueEstimate";
import { filmLabel } from "../lib/series";
import type { RunningAction } from "./types";
import type { JobProcess } from "./useJobControl";

/** One job of the activity strip, whoever started it. */
export interface ActivityJob {
  key: string;
  action: string;
  title: string;
  /** Null when the job belongs to no film of the list. */
  film: Film | null;
  process: JobProcess | null;
  /** Set for a job this app started. */
  own: RunningAction | null;
  percent: number | null;
  fps: number | null;
  secondsLeft: number | null;
  /** The part of the job that runs now. */
  step: string | null;
}

const ACTION_TEXT: Record<string, string> = {
  encode: "Encoding",
  test: "Testing",
  audio: "Converting audio",
  mux: "Muxing",
  cll: "Measuring CLL",
};

function liveNumbers(film: Film | null): Pick<ActivityJob, "percent" | "fps" | "secondsLeft" | "step"> {
  const live = film ? encodeProgress(film) : null;
  return {
    percent: live?.percent ?? null,
    fps: live?.fps ?? null,
    secondsLeft: live?.remainingSeconds ?? null,
    step: film ? testStep(film) : null,
  };
}

/** Every running job once: the app's own first, then film jobs from the queue or a console. */
export function activityJobs(input: {
  /** The app's long job, comparison and film creation. */
  own: (RunningAction | null)[];
  films: Film[];
  jobs: EngineJob[];
  processOf: (film: Film) => JobProcess | null;
}): ActivityJob[] {
  const { films, jobs, processOf } = input;
  const own = input.own.filter((action): action is RunningAction => action !== null);
  const started = own.map((action): ActivityJob => {
    const film = films.find((item) => item.id === action.filmId) ?? null;
    const encoding = (action.kind === "encode" || action.kind === "test") && film?.jobPhase !== undefined;
    return {
      key: action.id,
      action: encoding && film ? phaseText(film) : action.label,
      title: film ? filmLabel(film) : action.filmTitle,
      film,
      process: action,
      own: action,
      ...liveNumbers(encoding ? film : null),
    };
  });
  const taken = new Set(own.map((action) => action.filmId));
  const others = films
    .filter((film) => film.jobPhase && film.jobPhase !== "queue" && !taken.has(film.id))
    .map(
      (film): ActivityJob => ({
        key: `film-${film.id}`,
        action: phaseText(film),
        title: filmLabel(film),
        film,
        process: processOf(film),
        own: null,
        ...liveNumbers(film),
      }),
    );
  const known = new Set(films.map((film) => film.id.toLowerCase()));
  const strangers = jobs
    .filter(
      (job) =>
        job.kind === "film" && job.folder && !known.has(job.folder.toLowerCase()) && !isQueueRunnerJob(job),
    )
    .map(
      (job): ActivityJob => ({
        key: `job-${job.pid}`,
        action: ACTION_TEXT[job.action.toLowerCase()] ?? "Working",
        title: job.folder,
        film: null,
        process: { pid: job.pid, processStart: job.startedAt },
        own: null,
        ...liveNumbers(null),
      }),
    );
  return [...started, ...others, ...strangers];
}
