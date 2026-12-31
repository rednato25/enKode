import { useEffect, useState } from "react";
import type { Film } from "../../data/types";
import { errorText } from "../../lib/errors";
import { markUploaded, uploadedAt } from "../../lib/trackerSync";
import { formatStamp } from "../../lib/units";
import { Button } from "../Button";
import { useToast } from "../Toast";

/** The last step of a release, kept in the tracker. */
export function UploadedMark({ film, workDir }: { film: Film; workDir: string }) {
  const { pushToast } = useToast();
  const id = film.release ?? film.id;
  /** undefined while the tracker is read. */
  const [at, setAt] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let current = true;
    setAt(undefined);
    uploadedAt(workDir, id).then((found) => current && setAt(found ?? null), () => undefined);
    return () => {
      current = false;
    };
  }, [id, workDir]);
  if (!film.hasFinal || at === undefined) return null;

  const save = async (next: string | null) => {
    try {
      await markUploaded(workDir, film, next ?? undefined);
      setAt(next);
    } catch (caught) {
      pushToast(`Could not save it in the tracker: ${errorText(caught)}`);
    }
  };
  return at ? (
    <Button size="sm" variant="ghost" title="Click to clear the date" onClick={() => void save(null)}>
      Uploaded {formatStamp(at)}
    </Button>
  ) : (
    <Button size="sm" title="Keeps the date in the tracker" onClick={() => void save(new Date().toISOString())}>
      Mark uploaded
    </Button>
  );
}
