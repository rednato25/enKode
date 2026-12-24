import { useState } from "react";
import type { BatchErrors } from "../../app/useBatchActions";
import type { Film } from "../../data/types";
import { isBitrateFilm, normalizeCrfList, rateEditable } from "../../lib/batch";
import { errorText } from "../../lib/errors";
import { filmLabel } from "../../lib/series";
import { loadTestList, saveTestList } from "../../lib/testList";
import { Button } from "../Button";
import { TestListField } from "../TestListField";
import { BatchDialog, FailureList, filmCount } from "./BatchDialog";

interface QueueTestsDialogProps {
  films: Film[];
  autoSupported: boolean;
  onQueue: (films: Film[], crfs: string) => Promise<BatchErrors>;
  onClose: () => void;
  onDone: (message: string) => void;
}

/** One CRF list for the tests of several films. Tests never start an encode. */
export function QueueTestsDialog({ films, autoSupported, onQueue, onClose, onDone }: QueueTestsDialogProps) {
  const targets = films.filter((film) => !isBitrateFilm(film) && rateEditable(film));
  const [text, setText] = useState(() => loadTestList(autoSupported));
  const [working, setWorking] = useState(false);
  const [failures, setFailures] = useState<{ title: string; error: string }[]>([]);
  const crfs = normalizeCrfList(text);
  const skipped = films.length - targets.length;

  const submit = async () => {
    if (!crfs || !targets.length || working) return;
    setWorking(true);
    setFailures([]);
    try {
      const errors = await onQueue(targets, crfs);
      saveTestList(crfs);
      if (!errors.size) {
        onDone(`Tests of ${filmCount(targets.length)} queued.`);
        return;
      }
      setFailures(
        targets
          .filter((film) => errors.has(film.id))
          .map((film) => ({ title: filmLabel(film), error: errors.get(film.id)! })),
      );
    } catch (caught) {
      setFailures([{ title: "Tests not queued.", error: errorText(caught) }]);
    }
    setWorking(false);
  };

  return (
    <BatchDialog
      title="Queue tests"
      hint="Tests only. You choose the CRF afterwards."
      className="batch-modal-small"
      onClose={onClose}
      footer={
        <>
          <div className="spacer" />
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button data-autofocus variant="primary" disabled={!crfs || !targets.length || working} onClick={() => void submit()}>
            {working ? "Queueing…" : `Queue tests of ${filmCount(targets.length)}`}
          </Button>
        </>
      }
    >
      <TestListField value={text} autoSupported={autoSupported} onChange={setText} onSubmit={() => void submit()} />
      <ul className="batch-names">
        {targets.map((film) => (
          <li key={film.id}>{filmLabel(film)}</li>
        ))}
      </ul>
      {skipped ? (
        <p className="note">
          {filmCount(skipped)} left out: Compact films have a fixed bitrate, and encoded films need no tests.
        </p>
      ) : null}
      <FailureList items={failures} />
    </BatchDialog>
  );
}
