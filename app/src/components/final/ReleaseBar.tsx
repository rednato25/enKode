import type { ReactNode } from "react";
import { cx } from "../../lib/cx";
import type { DescriptionController } from "../description/useDescription";
import { Button } from "../Button";
import { Icon } from "../Icon";

/** Stays on top of the page: the state of the final, whether the description is saved, and Copy. */
export function ReleaseBar({ description, children, after }: { description: DescriptionController; children: ReactNode; after?: ReactNode }) {
  return (
    <div className="relbar">
      {children}
      <span className="spacer" />
      <CopyDescription description={description} />
      {after}
    </div>
  );
}

function CopyDescription({ description }: { description: DescriptionController }) {
  const { state, missing, copied, copy, text, session } = description;
  const list = missing.join(", ");
  return (
    <>
      {missing.length ? (
        <span className="relmissing" title={`Missing: ${list}`}>
          {copied === "yes" ? "Copied without" : "Missing"}: {list}
        </span>
      ) : null}
      <SaveLabel description={description} onRetry={() => void session.flush(true)} />
      <Button
        variant="primary"
        size="sm"
        className={cx("relcopy", copied === "yes" && "is-done")}
        disabled={!text.trim() || state.uploading || (state.loading && !state.draft)}
        title="Copy the description as BBCode"
        icon={<Icon name={copied === "yes" ? "check" : "copy"} size={13} />}
        onClick={() => void copy()}
      >
        {state.uploading ? "Uploading plots…" : copied === "yes" ? "Copied" : copied === "failed" ? "Copy failed" : "Copy BBCode"}
      </Button>
      <span className="sr-only" role="status">
        {copied === "yes"
          ? `Description copied.${missing.length ? ` Still missing: ${list}.` : ""}`
          : copied === "failed"
            ? "The clipboard refused the text. Open BBCode in the preview and copy it from there."
            : ""}
      </span>
    </>
  );
}

function SaveLabel({ description, onRetry }: { description: DescriptionController; onRetry: () => void }) {
  const { state, session } = description;
  if (state.save === "error") {
    return (
      <span className="relsave is-error" role="alert" title={state.saveError ?? undefined}>
        <span>Not saved: {state.saveError}</span>
        <button type="button" className="linkbtn" onClick={onRetry}>
          Retry
        </button>
      </span>
    );
  }
  if (state.loading && !state.result) return null;
  const saving = state.save !== "saved" || session.dirty();
  const fresh = state.mode === "form" && state.result?.current === null;
  return (
    <span className={cx("relsave", saving && "is-saving")}>
      {saving ? "Saving…" : fresh ? "Not written yet" : "Saved"}
    </span>
  );
}
