import type { VideoConfig } from "../../data/types";
import { deinterlaceChange, deinterlaceSummary, interlaceScanTime, THOROUGH_SCENES } from "../../lib/deinterlace";
import { Button } from "../Button";
import { Menu } from "../Menu";
import type { CheckedVideoCardProps } from "./types";

interface DeinterlaceCardProps extends CheckedVideoCardProps {
  dirty: boolean;
  onAnalyze: () => void;
  onAnalyzeThorough: () => void;
  onApply: () => void;
}

/**
 * Nothing to decide: no deinterlacer is on, and the scan found a progressive
 * film. `film new` scans every source that can be interlaced, so no saved scan
 * means a progressive one.
 */
export function isProgressive(config: Pick<VideoConfig, "deinterlace" | "interlaceScan"> | undefined): boolean {
  if (!config || config.deinterlace) return false;
  const scan = config.interlaceScan;
  return !scan || (scan.sure && !scan.recommended);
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

  if (isProgressive(film.videoConfig)) {
    return (
      <section className="card videocard deinterlaceline" id="video-deinterlace" aria-labelledby="video-deinterlace-title">
        <h2 id="video-deinterlace-title">Deinterlace</h2>
        <span title={scan ? scan.text : "The source is marked as progressive."}>Progressive, nothing to do</span>
        <Menu
          label="More deinterlace actions"
          items={[
            { label: scan ? "Analyze again" : "Analyze fields", onSelect: onAnalyze, disabled: Boolean(reason), title: reason },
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
