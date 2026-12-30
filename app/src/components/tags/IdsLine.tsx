import type { ReactNode } from "react";
import type { Film } from "../../data/types";
import { cx } from "../../lib/cx";
import { filmTags } from "../../lib/tagForm";
import { Icon } from "../Icon";

export interface IdsState {
  /** "tt0032599, movie/3085" */
  text: string;
  /** What is missing for the tags: "IMDb", "TMDb", both, or nothing. */
  missing: string;
}

/** TVDB is optional; without IMDb and TMDb the final MKV gets no tags. */
export function idsState(film: Film): IdsState {
  const { imdb, tmdb, tvdb } = filmTags(film);
  return {
    text: [imdb, tmdb, tvdb && `TVDB ${tvdb}`].filter(Boolean).join(", "),
    missing: [!imdb.trim() && "IMDb", !tmdb.trim() && "TMDb"].filter(Boolean).join(" and "),
  };
}

interface IdsLineProps {
  film: Film;
  /** Opens the editor on Mux, the one place where IDs are typed. */
  onChange: () => void;
  children?: ReactNode;
}

/** The IDs as text. A missing one is an amber block, so it is seen before hours of work. */
export function IdsLine({ film, onChange, children }: IdsLineProps) {
  const { text, missing } = idsState(film);
  return (
    <div className={cx("idsline", missing && "is-missing")} role="group" aria-label="IDs">
      <b>IDs</b>
      {missing ? (
        <span className="idsline-text">
          <strong>{missing} missing.</strong> The final MKV gets no tags{text ? ` (now ${text})` : ""}.
        </span>
      ) : (
        <span className="idsline-text">
          <span className="mono">{text}</span>
          <Icon name="check" size={13} strokeWidth={2.4} />
          <span className="sr-only">complete</span>
        </span>
      )}
      {children}
      <button type="button" className={missing ? "btn sm" : "linkbutton"} onClick={onChange}>
        {missing ? "Add IDs" : "Change"}
      </button>
    </div>
  );
}
