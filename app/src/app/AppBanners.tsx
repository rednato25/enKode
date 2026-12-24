import { Button } from "../components/Button";
import { SourceCompareFailureBar } from "../components/SourceCompareFailureBar";
import { ENGINE_LEGACY_WARNING } from "../lib/engine";
import { finalNeedsReview, type FailureRecovery } from "./failureRecovery";
import type { FailedAction } from "./types";
import type { SourceCompareController } from "./useSourceCompare";

interface EngineBannerProps {
  issues: string[];
  loading: boolean;
  onReload: () => void;
}

export function EngineBanner({ issues, loading, onReload }: EngineBannerProps) {
  if (!issues.length) return null;
  return (
    <div className="engine-banner" role="alert">
      <div className="engine-banner-text">
        <strong>{ENGINE_LEGACY_WARNING}</strong>
        <span>{issues.join(". ")}</span>
      </div>
      <Button variant="ghost" size="sm" disabled={loading} onClick={onReload}>
        {loading ? "Checking…" : "Reload engine"}
      </Button>
    </div>
  );
}

interface FailureBannersProps {
  sourceCompare: SourceCompareController;
  failed: FailedAction | null;
  recovery: FailureRecovery | null;
  onShowLog: (failed: FailedAction) => void;
  onDismiss: () => void;
  onReport: () => void;
}

export function FailureBanners({ sourceCompare, failed, recovery, onShowLog, onDismiss, onReport }: FailureBannersProps) {
  const { failure } = sourceCompare;
  const review = failed !== null && finalNeedsReview(failed);
  return (
    <>
      {failure ? (
        <SourceCompareFailureBar
          failure={failure}
          onShowLog={sourceCompare.showFailureLog}
          onEdit={() => sourceCompare.reopen(failure.draft)}
          onDismiss={sourceCompare.dismissFailure}
        />
      ) : null}
      {failed ? (
        <div className="job-banner job-banner-failed" role="alert">
          <span className="job-banner-dot" aria-hidden="true" />
          <span className="job-banner-label">
            {review ? "The final MKV is written, but the checks found errors" : `${failed.label} failed`}
          </span>
          <span className="job-banner-film">
            {failed.filmTitle}
            {review ? "" : ` · exit ${failed.exitCode}`}
          </span>
          <div className="job-banner-actions">
            {recovery ? (
              <Button size="sm" disabled={recovery.disabled} title={recovery.reason} onClick={recovery.run}>
                {recovery.label}
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" onClick={() => onShowLog(failed)}>
              Show log
            </Button>
            <Button size="sm" variant="ghost" onClick={onReport}>
              Report
            </Button>
            <Button size="sm" variant="ghost" onClick={onDismiss}>
              Dismiss
            </Button>
          </div>
        </div>
      ) : null}
    </>
  );
}
