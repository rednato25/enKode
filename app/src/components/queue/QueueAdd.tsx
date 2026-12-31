import { formatKbps } from "../../lib/units";
import { useId, useMemo, useState } from "react";
import type { Film } from "../../data/types";
import { cx } from "../../lib/cx";
import type { FilmStage } from "../../lib/filmStage";
import { filmLabel, groupBySeries } from "../../lib/series";
import { matchesQuery } from "../../lib/sidebarSections";
import { Button } from "../Button";

interface QueueAddProps {
  /** Films without a queued encode or a running job. */
  films: Film[];
  stageOf: (film: Film) => FilmStage;
  onAdd: (filmIds: string[]) => void;
  onClose: () => void;
}

const rateOf = (film: Film) =>
  film.encodeRc === "2pass"
    ? formatKbps(film.encodeBitrate ?? 0)
    : film.encodeCrf === null || film.encodeCrf === undefined
      ? "no CRF"
      : `CRF ${film.encodeCrf}`;

/** Pick any number of films for the queue. Nothing is added before the check that follows. */
export function QueueAdd({ films, stageOf, onAdd, onClose }: QueueAddProps) {
  const headingId = useId();
  const [query, setQuery] = useState("");
  const [withFinished, setWithFinished] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const unfinished = films.filter((film) => film.section !== "finished");
  const pool = withFinished || !unfinished.length ? films : unfinished;
  const shown = useMemo(
    () => groupBySeries(pool.filter((film) => matchesQuery(film, query))).flatMap((group) => group.films),
    [pool, query],
  );
  const chosen = shown.filter((film) => picked.has(film.id));
  const allShown = shown.length > 0 && chosen.length === shown.length;

  const toggle = (ids: string[], on: boolean) =>
    setPicked((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  return (
    <section
      className="card qadd"
      aria-labelledby={headingId}
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
    >
      <div className="qcardhead">
        <h2 id={headingId}>Add films</h2>
        <input
          className="inp qaddsearch"
          type="search"
          autoFocus
          value={query}
          placeholder="Filter films"
          aria-label="Filter films"
          onChange={(event) => setQuery(event.target.value)}
        />
        {unfinished.length && unfinished.length < films.length ? (
          <label className="qaddtoggle">
            <input type="checkbox" checked={withFinished} onChange={(event) => setWithFinished(event.target.checked)} />
            Show finished films
          </label>
        ) : null}
      </div>
      {shown.length ? (
        <ul className="qaddlist">
          {shown.map((film) => {
            const stage = stageOf(film);
            const open = stage.tone === "wait" || stage.tone === "bad";
            return (
              <li key={film.id}>
                <label className="qaddfilm">
                  <input
                    type="checkbox"
                    checked={picked.has(film.id)}
                    onChange={(event) => toggle([film.id], event.target.checked)}
                  />
                  <span className="qaddname" title={film.release ?? film.id}>
                    {filmLabel(film)} {film.year ? <span className="qaddyear">{film.year}</span> : null}
                  </span>
                  <span className={cx("qaddstage", open && "wait")}>{stage.label}</span>
                  <span className="qaddrate">{rateOf(film)}</span>
                </label>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="qemptyline">
          {films.length ? `No film matches “${query.trim()}”.` : "Every film is queued or has a running job."}
        </div>
      )}
      <div className="qaddfoot">
        <label className="qaddtoggle">
          <input
            type="checkbox"
            checked={allShown}
            disabled={!shown.length}
            onChange={(event) => toggle(shown.map((film) => film.id), event.target.checked)}
          />
          Select all
        </label>
        <span className="note">Next you see each film with its CRF and any problem. Nothing is queued before that.</span>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" disabled={!chosen.length} onClick={() => onAdd(chosen.map((film) => film.id))}>
          {chosen.length > 1 ? `Check and add ${chosen.length} films` : "Check and add"}
        </Button>
      </div>
    </section>
  );
}
