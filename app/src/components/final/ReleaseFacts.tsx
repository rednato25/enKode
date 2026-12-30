import type { Film, TabKey } from "../../data/types";
import { finalQualityReport, qualityVerdict } from "../../lib/finalQuality";
import type { FinalActionKey } from "../../screens/FinalScreen";
import { IdsLine, idsState } from "../tags/IdsLine";

interface ReleaseFactsProps {
  film: Film;
  busy: boolean;
  blockedReason?: string;
  onRun: (action: FinalActionKey) => void;
  onOpenTab: (tab: TabKey) => void;
}

/** One line each: the IDs, edited on Mux, and the quality of the encode, reported in full on Encode. */
export function ReleaseFacts({ film, busy, blockedReason, onRun, onOpenTab }: ReleaseFactsProps) {
  const report = finalQualityReport(film);
  const verdict = report && qualityVerdict(report);
  // The IDs belong to the mux: after a change the final MKV still has the old ones. Null is a final made before
  // the engine tracked changes, which may lack them too.
  const canWrite = film.hasFinal && film.finalFreshness?.mux_stale !== false && !idsState(film).missing;
  return (
    <div className="relfacts">
      <IdsLine film={film} onChange={() => onOpenTab("mux")}>
        {canWrite ? (
          <button
            type="button"
            className="linkbutton"
            disabled={busy || Boolean(blockedReason)}
            title={blockedReason ?? "film tags: write these IDs into the final MKV, without a new mux"}
            onClick={() => onRun("tags")}
          >
            Write into the MKV
          </button>
        ) : null}
      </IdsLine>
      {verdict ? (
        <div className="idsline" role="group" aria-label="Encode quality">
          <b>Encode quality</b>
          <span className="idsline-text" data-tone={verdict.tone}>
            {verdict.text}
          </span>
          <button type="button" className="linkbutton" onClick={() => onOpenTab("encode")}>
            Full report
          </button>
        </div>
      ) : null}
    </div>
  );
}
