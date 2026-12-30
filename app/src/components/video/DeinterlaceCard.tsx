import { deinterlaceChange, deinterlaceSummary, fieldState, interlaceScanTime, THOROUGH_SCENES } from "../../lib/deinterlace";
import { Button } from "../Button";
import { Menu } from "../Menu";
import type { CheckedVideoCardProps } from "./types";

interface DeinterlaceCardProps extends CheckedVideoCardProps {
  dirty: boolean;
  onAnalyze: () => void;
  onAnalyzeThorough: () => void;
  onApply: () => void;
}

export function DeinterlaceCard({ film, dirty, blockedReason, onAnalyze, onAnalyzeThorough, onApply }: DeinterlaceCardProps) {
  const setting = film.videoConfig?.deinterlace ?? null;
  const scan = film.videoConfig?.interlaceScan ?? null;
  const reason = dirty ? "Save the video changes first." : blockedReason;
  const thorough = {
    label: `Analyze thoroughly (${THOROUGH_SCENES} scenes)`,
    onSelect: onAnalyzeThorough,
    disabled: Boolean(reason),
    title: reason ?? "A firmer answer, about 30 seconds.",
  };

  const state = fieldState(film);
  if (state !== "decide") {
    const analyzed = state === "progressive";
    return (
      <section className="card videocard deinterlaceline" id="video-deinterlace" aria-labelledby="video-deinterlace-title">
        <h2 id="video-deinterlace-title">Deinterlace</h2>
        <span
          title={
            scan?.text ?? (analyzed ? "Film at 24 fps, UHD and HDR sources are progressive." : "This source can be interlaced or telecined.")
          }
        >
          {analyzed ? "Progressive, nothing to do" : "Not analyzed"}
        </span>
        {analyzed ? null : (
          <Button
            size="sm"
            disabled={Boolean(reason)}
            title={reason ?? "Measure 40 scenes of the source before the tests. Changes nothing."}
            onClick={onAnalyze}
          >
            Analyze fields
          </Button>
        )}
        <Menu
          label="More deinterlace actions"
          items={[
            ...(analyzed
              ? [{ label: scan ? "Analyze again" : "Analyze fields", onSelect: onAnalyze, disabled: Boolean(reason), title: reason }]
              : []),
            thorough,
          ]}
        />
      </section>
    );
  }

  const change = deinterlaceChange(scan, setting);
  const when = scan ? interlaceScanTime(scan) : "";
  const target = scan?.recommended ?? null;
  const changes = change === "apply" || change === "remove";
  return (
    <section className="card videocard deinterlacecard" id="video-deinterlace" aria-labelledby="video-deinterlace-title">
      <div className="edgeshead">
        <h2 id="video-deinterlace-title">Deinterlace</h2>
        <span className="videonote">{deinterlaceSummary(setting)}</span>
      </div>
      {scan ? (
        <div className={`deinterlacescan${scan.sure ? "" : " mixed"}`} role="status">
          <div className="deinterlacescanhead">
            <strong>{scan.sure ? "Field analysis" : "Mixed film — check the picture"}</strong>
            {when ? <time dateTime={scan.at}>{scan.scenes ?? 40} scenes · {when}</time> : null}
          </div>
          <p>{scan.text}</p>
        </div>
      ) : (
        <p className="dhint">No field analysis saved. Analyze the fields before running tests.</p>
      )}
      {changes ? (
        <p className="deinterlacechange">
          Recommended: from {deinterlaceSummary(setting)} to <b>{target ? deinterlaceSummary(target) : "None"}</b>. This rebuilds video.vpy;
          tests and encodes made before it no longer fit.
        </p>
      ) : change === "same" ? (
        <p className="dhint">The recommendation is applied.</p>
      ) : scan && !target ? (
        <p className="dhint">No automatic change.</p>
      ) : null}
      <div className="edgesactions">
        {changes ? (
          <Button
            size="sm"
            variant="primary"
            disabled={Boolean(reason)}
            title={reason ?? "Apply the saved recommendation and rebuild video.vpy."}
            onClick={onApply}
          >
            {change === "remove" ? "Remove deinterlacing" : `Apply ${target?.method.toUpperCase() ?? ""}`}
          </Button>
        ) : null}
        <Button
          size="sm"
          disabled={Boolean(reason)}
          title={reason ?? "Measure 40 scenes of the source. Saves a recommendation and changes nothing."}
          onClick={onAnalyze}
        >
          {scan ? "Analyze again" : "Analyze fields"}
        </Button>
        <Menu label="More deinterlace actions" items={[thorough]} />
      </div>
    </section>
  );
}
