import type { Film } from "../data/types";
import type { EngineJob, QueueInfo } from "../lib/bridge";
import {
  isQueueRunnerForEngine,
  parseQueueItems,
  parseQueueTestSpec,
  resolveQueueFilm,
} from "../lib/queue";

export interface QueueView {
  count: number;
  paused: boolean;
  runner: EngineJob | undefined;
  activeFilm: Film | undefined;
  /** 1-based position of the running entry. */
  activeIndex: number | undefined;
  nextFilm: Film | undefined;
  /** 1-based position of the selected film's encode entry; 0 when not queued. */
  selectedPosition: number;
}

/** What the queue file and the running jobs mean for the banners and forms. */
export function queueView(input: {
  queue: QueueInfo | null;
  jobs: EngineJob[];
  filmPy: string;
  films: Film[];
  selectedFilm: Film | undefined;
}): QueueView {
  const { queue, jobs, filmPy, films, selectedFilm } = input;
  const runner = jobs.find((job) => isQueueRunnerForEngine(job, filmPy));
  const entries = parseQueueItems(queue?.txt).map((raw) => ({
    film: resolveQueueFilm(raw, films),
    test: Boolean(parseQueueTestSpec(raw).spec),
  }));
  const active = runner
    ? entries.find(({ film, test }) => film?.jobPhase && (film.jobPhase === "test") === test)
    : undefined;
  return {
    count: entries.length,
    paused: Boolean(queue?.paused),
    runner,
    activeFilm: active?.film,
    activeIndex: active ? entries.indexOf(active) + 1 : undefined,
    nextFilm: entries.find((entry) => entry !== active && entry.film)?.film,
    selectedPosition: selectedFilm
      ? entries.findIndex((entry) => !entry.test && entry.film?.id === selectedFilm.id) + 1
      : 0,
  };
}
