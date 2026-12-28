import {
  deinterlaceChange,
  deinterlaceSummary,
  interlaceScanTime,
} from "../../lib/deinterlace";
import { Button } from "../Button";
import type { CheckedVideoCardProps } from "./types";

interface DeinterlaceCardProps extends CheckedVideoCardProps {
  dirty: boolean;
  onAnalyze: () => void;
  onAnalyzeThorough: () => void;
  onApply: () => void;
  onPreview: () => void;
}

export function DeinterlaceCard({
  film,
  dirty,
  blockedReason,
  onAnalyze,
  onAnalyzeThorough,
  onApply,
  onPreview,
}: DeinterlaceCardProps) {
  const setting = film.videoConfig?.deinterlace ?? null;
  const scan = film.videoConfig?.interlaceScan ?? null;
  const change = deinterlaceChange(scan, setting);
  const reason = dirty ? "Save the video changes first." : blockedReason;
  const when = scan ? interlaceScanTime(scan) : "";
  const target = scan?.recommended ?? null;

  return (
    <section className="card videocard deinterlacecard" id="video-deinterlace" aria-labelledby="video-deinterlace-title">
      <div className="edgeshead">
        <h2 id="video-deinterlace-title">Deinterlace</h2>
        <span className="videonote">{deinterlaceSummary(setting)}</span>
      </div>
      <p className="dhint">
        Measure the source fields before tests. Telecined film uses TIVTC; real interlaced video uses QTGMC.
      </p>
      {scan ? (
        <div className={`deinterlacescan${scan.sure ? "" : " mixed"}`} role="status">
          <div className="deinterlacescanhead">
            <strong>{scan.sure ? "Field analysis" : "Mixed film — check the picture"}</strong>
            {when ? <time dateTime={scan.at}>{scan.scenes ?? 40} scenes · {when}</time> : null}
          </div>
          <p>{scan.text}</p>
          <p>
            <span className="videonote">Recommendation</span>{" "}
            {target ? deinterlaceSummary(target) : scan.sure ? "No deinterlacing (progressive)" : "No automatic change"}
          </p>
        </div>
      ) : (
        <p className="dhint">No field analysis saved. Analyze the fields before running tests.</p>
      )}
      {scan && (change === "apply" || change === "remove") ? (
        <p className="deinterlacechange">
          Change: <code>video.filters.deinterlace</code> from {deinterlaceSummary(setting)} to{" "}
          {target ? deinterlaceSummary(target) : "None"}; video.vpy will be rebuilt.
        </p>
      ) : null}
      {scan && change === "same" ? <p className="dhint">This recommendation is already applied.</p> : null}
      <div className="edgesactions">
        <Button
          size="sm"
          disabled={Boolean(reason)}
          title={reason ?? "Measure 40 scenes from the source. Saves the recommendation without changing the setting."}
          onClick={onAnalyze}
        >
          {scan ? "Analyze again" : "Analyze fields"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={Boolean(reason)}
          title={reason ?? "Measure 120 scenes for a firmer answer (about 30 seconds)."}
          onClick={onAnalyzeThorough}
        >
          Analyze thoroughly (120 scenes)
        </Button>
        {setting ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={Boolean(reason)}
            title={reason ?? "Open VSView with Source (no deinterlace) and the deinterlaced source, plus the final encode when it exists. Nothing is encoded; pick frames and upload them."}
            onClick={onPreview}
          >
            Open raw vs {setting.method.toUpperCase()} in VSView
          </Button>
        ) : null}
        {scan && (change === "apply" || change === "remove") ? (
          <Button
            size="sm"
            variant="primary"
            disabled={Boolean(reason)}
            title={reason ?? "Apply the saved recommendation and rebuild video.vpy."}
            onClick={onApply}
          >
            {change === "remove" ? "Remove deinterlacing" : `Apply ${scan.recommended?.method.toUpperCase() ?? ""}`}
          </Button>
        ) : null}
      </div>
      <p className="dhint">
        Changing this rebuilds video.vpy. Existing tests and encodes used the old frames: run tests again.
      </p>
    </section>
  );
}
