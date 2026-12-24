import { useId, useState } from "react";
import type { Film } from "../data/types";
import { releaseNameError } from "../lib/renameRelease";
import { Button } from "./Button";
import { Field } from "./Field";
import { Icon } from "./Icon";
import { Modal } from "./Modal";

interface RenameDialogProps {
  film: Film;
  onRename: (name: string) => Promise<boolean>;
  onClose: () => void;
}

/** New release name for film.json and the final MKV together. */
export function RenameDialog({ film, onRename, onClose }: RenameDialogProps) {
  const id = useId();
  const current = film.release ?? film.id;
  const [name, setName] = useState(current);
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  const next = name.trim().replace(/\.mkv$/i, "");
  const error = releaseNameError(next);
  const submit = async () => {
    if (working || error || next === current) return;
    setWorking(true);
    setFailed(false);
    if (await onRename(next)) onClose();
    else {
      setWorking(false);
      setFailed(true);
    }
  };
  return (
    <Modal labelledBy={`${id}-title`} onClose={onClose} className="renamedialog">
      <div className="mhead">
        <h2 id={`${id}-title`}>Rename release</h2>
        <button className="x" type="button" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={15} strokeWidth={2} />
        </button>
      </div>
      <form
        className="mbody"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field label="Release name" htmlFor={`${id}-name`}>
          <input id={`${id}-name`} className="inp mono" data-autofocus value={name} spellCheck={false} onChange={(event) => setName(event.target.value)} />
        </Field>
        <p className="dhint">
          {film.hasFinal
            ? "The final MKV gets the same name. No new mux is needed; verify it once more afterwards. The folder keeps its name."
            : "The final MKV will get this name. The folder keeps its name."}
        </p>
        {error || failed ? (
          <div className="video-error" role="alert">
            {error ?? "Not renamed. Close the MKV in other programs and check that the film is not in the queue."}
          </div>
        ) : null}
        <div className="mfoot">
          <div className="spacer" />
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={working || Boolean(error) || next === current}>
            {working ? "Renaming…" : "Rename"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
