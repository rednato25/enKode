import { plotsToUpload, type DescriptionSession, type DescriptionState } from "../../lib/descriptionSession";
import { Button } from "../Button";

/** The charts that are not on slow.pics yet. This button uploads them, and so does Copy BBCode. */
export function PlotUpload({ session, state }: { session: DescriptionSession; state: DescriptionState }) {
  const waiting = plotsToUpload(state.result);
  const missing = state.linksToAdd.filter((line) => !state.text.includes(line));
  if (missing.length) {
    return (
      <div className="dbanner" role="status">
        <span>
          Plots uploaded. This text was edited by hand, so add the links under COMPARISONS yourself.
          {missing.map((line) => (
            <small key={line}>
              <code>{line}</code>
            </small>
          ))}
        </span>
      </div>
    );
  }
  if (!waiting.length) return null;
  const names = [...new Set(waiting.map((item) => item.label))].join(", ");
  return (
    <div className="dbanner" role={state.uploadError ? "alert" : undefined}>
      <span>
        {state.uploading ? "Uploading plots" : state.uploadError ? "Plots not uploaded" : "Plots of this encode are not on slow.pics"}
        <small>
          {state.uploading
            ? `${names}. ${waiting.length > 1 ? `slow.pics takes one page a minute, so this takes about ${waiting.length === 2 ? "a minute" : `${waiting.length - 1} minutes`}.` : "slow.pics takes one page a minute, so it can take that long after another upload."}`
            : state.uploadError ??
            `${names}. ${waiting.some((item) => item.started) ? "An upload was stopped; it goes on from there. " : ""}${state.mode === "form" ? "Copy BBCode uploads them and adds their links." : ""}`}
        </small>
      </span>
      <Button size="sm" disabled={state.uploading || state.save === "saving"} onClick={() => void session.uploadPlots()}>
        {state.uploading ? "Uploading…" : "Upload plots"}
      </Button>
    </div>
  );
}
