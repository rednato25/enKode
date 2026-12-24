import { useState } from "react";
import type { Film } from "../data/types";
import { Button } from "./Button";

interface MovedFinalBannerProps {
  film: Film;
  busy: boolean;
  /** Without a name: take the one the file has now. */
  onRename: (name?: string) => Promise<boolean>;
}

/** The final MKV was renamed outside enKode. Without this the film would ask for a new mux. */
export function MovedFinalBanner({ film, busy, onRename }: MovedFinalBannerProps) {
  const [working, setWorking] = useState(false);
  if (!film.movedFinal) return null;
  const run = (name?: string) => {
    setWorking(true);
    void onRename(name).finally(() => setWorking(false));
  };
  const disabled = busy || working;
  return (
    <div className="dbanner movedfinal" role="status">
      <span>
        The final MKV was renamed outside enKode. No new mux is needed.
        <small className="mono">{film.movedFinal}</small>
      </span>
      <span className="dbanneractions">
        <Button size="sm" disabled={disabled} onClick={() => run(film.release)}>
          Put the old name back
        </Button>
        <Button size="sm" variant="primary" disabled={disabled} onClick={() => run()}>
          Use the new name
        </Button>
      </span>
    </div>
  );
}
