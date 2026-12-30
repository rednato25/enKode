import { useState } from "react";
import type { Film } from "../../data/types";
import type { FilmGroup } from "../../lib/descriptionHints";
import type { DescriptionSession, DescriptionState } from "../../lib/descriptionSession";
import { updateNumbers } from "../../lib/descriptionText";
import { Button } from "../Button";
import { ConfirmDialog } from "../ConfirmDialog";

interface TextEditorProps {
  film: Film;
  group: FilmGroup | null;
  session: DescriptionSession;
  state: DescriptionState;
  /** False with an engine from before the form. */
  canUseForm: boolean;
}

/** descriere.txt as BBCode, for a text edited by hand. */
export function TextEditor({ film, group, session, state, canUseForm }: TextEditorProps) {
  const [confirmSaved, setConfirmSaved] = useState(false);
  const { result } = state;
  const byHand = Boolean(result?.edited_by_hand) || state.text !== state.textBase;
  const covers = result?.warnings.some((item) => item.code === "series_text") && group?.episodes;
  const others = group?.films.filter((item) => item.id !== film.id).flatMap((item) => item.path ?? []) ?? [];
  const numbers =
    result?.stale && state.text === state.textBase ? updateNumbers(state.text, result.text, result.changes) : null;

  return (
    <div className="dtext">
      {result?.stale ? (
        <div className="dbanner">
          <span>
            Bitrate and size changed since this text was built
            <small>{changeList(state)}</small>
          </span>
          {numbers ? (
            <Button size="sm" onClick={() => session.editText(numbers)}>
              Update numbers
            </Button>
          ) : null}
        </div>
      ) : null}
      {canUseForm ? (
        <div className="dbanner">
          <span>
            {byHand
              ? "This text was edited by hand, so nothing rewrites it."
              : "Editing the text here turns the form off until you read the text back into rows."}
          </span>
          {byHand ? (
            <span className="dbanneractions">
              {covers ? (
                <Button size="sm" disabled={state.importing} onClick={() => void session.readRows(others)}>
                  {state.importing ? "Reading…" : `Turn into one form for ${others.length + 1} episodes`}
                </Button>
              ) : null}
              <Button
                size="sm"
                variant={covers ? "ghost" : "default"}
                disabled={state.importing}
                title="Shows what changes before anything is written"
                onClick={() => void session.readRows()}
              >
                {covers ? "Only this episode" : state.importing ? "Reading…" : "Turn into editable form"}
              </Button>
              {result?.has_model ? (
                <Button size="sm" variant="ghost" onClick={() => setConfirmSaved(true)}>
                  Back to the saved form
                </Button>
              ) : null}
            </span>
          ) : (
            <Button size="sm" onClick={() => session.openForm()}>
              Back to form
            </Button>
          )}
        </div>
      ) : (
        <div className="dbanner">
          <span>
            The installed engine has no description form.
            <small>Run film deploy to get it. The text can be edited here.</small>
          </span>
        </div>
      )}
      <textarea
        className="dinput dtextarea"
        aria-label="Description text (BBCode)"
        value={state.text}
        placeholder="No description yet."
        spellCheck={false}
        onChange={(event) => session.editText(event.target.value)}
      />
      {confirmSaved ? (
        <ConfirmDialog
          title="Go back to the saved form?"
          description="The rows saved before replace the text edited by hand. The old text is kept in descriere.prev.txt."
          confirmLabel="Use the saved form"
          onConfirm={() => {
            setConfirmSaved(false);
            void session.useSavedRows();
          }}
          onClose={() => setConfirmSaved(false)}
        />
      ) : null}
    </div>
  );
}

export function changeList(state: DescriptionState): string {
  const names: Record<string, string> = {
    bitrate: "Bitrate",
    size: "Size",
    log: "Encoder log",
    "video bitrate": "Share of the source bitrate",
  };
  return (state.result?.changes ?? [])
    .map((item) => {
      const episode = item.episode === null ? "" : ` (episode ${item.episode})`;
      return item.what === "log" ? `${names.log}${episode} is new` : `${names[item.what]}${episode} ${item.old} is now ${item.new}`;
    })
    .join(", ");
}
