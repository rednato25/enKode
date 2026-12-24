import { useState } from "react";
import type { Film } from "../../data/types";
import { cx } from "../../lib/cx";
import type { SeriesInfo } from "../../lib/description";
import { descriptionStage, type FilmGroup } from "../../lib/descriptionHints";
import type { DescriptionSession } from "../../lib/descriptionSession";
import { normalizePath } from "../../lib/engine";
import { episodeLabel, episodeLabels } from "../../lib/series";
import { normalText } from "../../lib/descriptionText";
import { Button } from "../Button";

const STAGE = {
  none: "no description yet",
  open: "placeholder text left",
  written: "description written",
} as const;

/** The other films of the season or film series, with the state of their descriptions. */
export function GroupStrip({
  film,
  group,
  text,
  sharedDirs,
  onOpenFilm,
}: {
  film: Film;
  group: FilmGroup;
  /** The text of `film` as it is on this page. */
  text: string;
  /** Folders that hold the same text. */
  sharedDirs: readonly string[];
  onOpenFilm: (filmId: string) => void;
}) {
  const labels = episodeLabels(group.films);
  const shared = new Set(sharedDirs.map(normalizePath));
  return (
    <nav className="dgroup" aria-label={`Descriptions of ${group.title || "this series"}`}>
      <span className="dhint">{group.title || "Series"}</span>
      {group.films.map((item, index) => {
        const current = item.id === film.id;
        const stage = descriptionStage(current || shared.has(normalizePath(item.path)) ? text : item.descriptionTxt);
        return (
          <button
            key={item.id}
            type="button"
            className={cx("dgroupfilm", stage)}
            aria-current={current ? "true" : undefined}
            title={`${item.title}: ${STAGE[stage]}`}
            onClick={current ? undefined : () => onOpenFilm(item.id)}
          >
            <i aria-hidden="true" />
            {labels[index]}
            <span className="sr-only">, {STAGE[stage]}</span>
          </button>
        );
      })}
    </nav>
  );
}

interface SeriesPanelProps {
  film: Film;
  group: FilmGroup | null;
  series: SeriesInfo | null;
  busy: boolean;
  session: DescriptionSession;
}

/** One description for several episodes: choose them, or edit the shared title. */
export function SeriesPanel({ film, group, series, busy, session }: SeriesPanelProps) {
  const [choosing, setChoosing] = useState(false);
  const shared = new Set((series?.dirs ?? []).map(normalizePath));
  const candidates = group?.episodes ? group.films : [];
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  if (!series && candidates.length < 2) return null;

  const open = () => {
    setChosen(new Set(candidates.filter((item) => !series || shared.has(normalizePath(item.path))).map((item) => item.id)));
    setChoosing(true);
  };
  const picked = candidates.filter((item) => item.id === film.id || chosen.has(item.id));
  const others = picked.filter((item) => item.id !== film.id);
  const own = normalText(film.descriptionTxt);
  const replaced = others.filter((item) => {
    const text = normalText(item.descriptionTxt);
    return text !== "" && text !== own && !shared.has(normalizePath(item.path));
  });

  return (
    <div className="dseries">
      <div className="dseriesline">
        <span>
          {series
            ? `Shared description for ${series.dirs.length} episodes`
            : `${candidates.length} episodes found in this work folder.`}
        </span>
        {!choosing && candidates.length > 1 ? (
          <Button size="sm" variant={series ? "ghost" : "default"} disabled={busy} onClick={open}>
            {series ? "Change episodes" : "Share one description"}
          </Button>
        ) : null}
        {series && !choosing ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            title="The other episodes keep the shared text"
            onClick={() => void session.setSeries([])}
          >
            Describe this episode alone
          </Button>
        ) : null}
      </div>
      {choosing ? (
        <div className="dserieschoose">
          <div className="dseriesfilms">
            {candidates.map((item) => (
              <label key={item.id} title={item.title}>
                <input
                  type="checkbox"
                  checked={item.id === film.id || chosen.has(item.id)}
                  disabled={item.id === film.id}
                  onChange={(event) => {
                    const next = new Set(chosen);
                    if (event.target.checked) next.add(item.id);
                    else next.delete(item.id);
                    setChosen(next);
                  }}
                />
                {episodeLabel(item)}
              </label>
            ))}
          </div>
          {replaced.length ? (
            <p className="dwarn">
              Replaces the text of {replaced.map(episodeLabel).join(", ")}. The old texts stay in descriere.prev.txt.
            </p>
          ) : null}
          <div className="dseriesline">
            <Button
              size="sm"
              variant="primary"
              disabled={!others.length || busy}
              onClick={() => {
                setChoosing(false);
                void session.setSeries(others.flatMap((item) => item.path ?? []));
              }}
            >
              {`Share with ${others.length} ${others.length === 1 ? "episode" : "episodes"}`}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setChoosing(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      {series ? (
        <div className="dseriesnames">
          {(["title", "name"] as const).map((field) => (
            <label key={field}>
              <span>{field === "title" ? "Title" : "Release name"}</span>
              <input
                className="dinput"
                value={series[field]}
                placeholder={series.auto[field]}
                spellCheck={false}
                onChange={(event) =>
                  session.edit((draft) =>
                    draft.series ? { ...draft, series: { ...draft.series, [field]: event.target.value } } : draft,
                  )
                }
              />
            </label>
          ))}
        </div>
      ) : null}
    </div>
  );
}
