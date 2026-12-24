import type { BrokenFilm } from "../lib/bridge";
import { Button } from "./Button";

/** Shown while the films on screen may be older than the disk. enKode keeps retrying. */
export function SidebarNotice({ notice, onRetry }: { notice: string | null; onRetry: () => void }) {
  if (!notice) return null;
  return (
    <div className="sidenotice" role="status" title={notice}>
      <span>The film list may be out of date. Trying again.</span>
      <Button size="sm" variant="ghost" onClick={onRetry}>
        Retry now
      </Button>
    </div>
  );
}

interface BrokenFilmsProps {
  broken: BrokenFilm[];
  onOpenFolder: (path: string) => void;
}

/** Film folders whose film.json cannot be read. */
export function BrokenFilms({ broken, onOpenFolder }: BrokenFilmsProps) {
  if (!broken.length) return null;
  return (
    <>
      <h3 className="sect">
        Cannot be read <span>{broken.length}</span>
      </h3>
      <ul className="films">
        {broken.map((film) => (
          <li className="brokenfilm" key={film.dir}>
            <span className="brokenfilm-name" title={film.folder}>
              {film.folder}
            </span>
            <span className="brokenfilm-error" title={film.error}>
              {film.error}
            </span>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Open folder of ${film.folder}`}
              onClick={() => onOpenFolder(film.dir)}
            >
              Open folder
            </Button>
          </li>
        ))}
      </ul>
    </>
  );
}
