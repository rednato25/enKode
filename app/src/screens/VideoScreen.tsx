import { useState } from "react";
import type { Film, VideoConfig } from "../data/types";
import { Button } from "../components/Button";
import { DeinterlaceCard } from "../components/video/DeinterlaceCard";
import { EmptyState } from "../components/EmptyState";
import { EdgesCard } from "../components/video/EdgesCard";
import { EncoderDetails } from "../components/video/EncoderDetails";
import { GeometryCard } from "../components/video/GeometryCard";
import { RateCard } from "../components/video/RateCard";
import { useEditorRegistration } from "../lib/editorGuard";
import { hdrSummary } from "../lib/hdrInfo";
import { useRebasedDraft } from "../lib/rebaseDraft";
import { checkVideoDraft, videoDraft } from "../lib/videoForm";
import type { Crop } from "../lib/videoGeometry";

interface VideoScreenProps {
  film: Film;
  busy: boolean;
  blockedReason?: string;
  /** A comparison or a preview is opening in VSView. */
  compareRunning?: boolean;
  onSave: (pairs: string[]) => Promise<boolean>;
  onRunEdges: () => void;
  onClearEdges: () => void;
  onViewEdges: () => void;
  onViewSource: () => void;
  onPreviewCrop: (crop: Crop, width: number, height: number, resize: string) => void;
  onAnalyzeDeinterlace: () => void;
  onAnalyzeDeinterlaceThorough: () => void;
  onApplyDeinterlace: () => void;
}

interface VideoFormProps extends VideoScreenProps {
  config: VideoConfig;
}

function VideoForm({
  film,
  config,
  busy,
  blockedReason,
  compareRunning = false,
  onSave,
  onRunEdges,
  onClearEdges,
  onViewEdges,
  onViewSource,
  onPreviewCrop,
  onAnalyzeDeinterlace,
  onAnalyzeDeinterlaceThorough,
  onApplyDeinterlace,
}: VideoFormProps) {
  const { draft, setDraft, discard } = useRebasedDraft(videoDraft(config));
  const [saving, setSaving] = useState(false);

  const check = checkVideoDraft(film, config, draft);
  const { errors, detailErrors, warnings, pairs } = check;
  // These show inside their section.
  const pageErrors = errors.filter((error) => !detailErrors.includes(error));
  const { problems } = hdrSummary(film);
  const locked = busy || saving;
  const dirty = pairs.length > 0;
  const canSave = !locked && errors.length === 0 && pairs.length > 0;
  const save = async () => {
    setSaving(true);
    try {
      return await onSave(pairs);
    } finally {
      setSaving(false);
    }
  };

  useEditorRegistration({ dirty, canSave, label: "Video", save, discard });

  const source = film.sourceInfo;
  const previewReason = busy
    ? (blockedReason ?? "Wait for this film's running job to finish.")
    : compareRunning
      ? "Another preview is opening in VSView."
      : undefined;
  const card = { film, draft, setDraft, check, blockedReason, previewReason, dirty };
  return (
    <div className="video-body">
      <div className="videohead">
        <div>
          <div className="videotitle">Video</div>
          <div className="videosub">
            {source?.width ? `${source.width}×${source.height}` : "Unknown source"}
            {" to "}
            {check.target ? `${check.target.width}×${check.target.height}` : "—"}, {film.codec}
          </div>
        </div>
        <div className="videoactions">
          <Button variant="ghost" disabled={locked || !dirty} onClick={discard}>
            Discard
          </Button>
          <Button variant="primary" disabled={!canSave} title={errors[0] ?? "Save (Ctrl+S)"} onClick={() => void save()}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>

      {problems.length || pageErrors.length || warnings.length ? (
        <div className="formmessages">
          {[...problems, ...pageErrors].map((error) => (
            <div className="video-error" key={error} role="alert">
              {error}
            </div>
          ))}
          {warnings.map((warning) => (
            <div className="video-warning" key={warning}>
              {warning}
            </div>
          ))}
        </div>
      ) : null}

      <fieldset className="videoform" disabled={locked}>
        <div className="videogrid">
          <GeometryCard {...card} onViewSource={onViewSource} onPreviewCrop={onPreviewCrop} />
          <div className="videocol">
            <RateCard {...card} />
            <DeinterlaceCard
              {...card}
              onAnalyze={onAnalyzeDeinterlace}
              onAnalyzeThorough={onAnalyzeDeinterlaceThorough}
              onApply={onApplyDeinterlace}
            />
          </div>
        </div>
        <EdgesCard {...card} onRunEdges={onRunEdges} onClearEdges={onClearEdges} onViewEdges={onViewEdges} />
        <EncoderDetails {...card} />
      </fieldset>
    </div>
  );
}

export function VideoScreen(props: VideoScreenProps) {
  if (!props.film.videoConfig) {
    return (
      <EmptyState icon="film" title="No video settings" description="film.json of this film has no video section." />
    );
  }
  return <VideoForm {...props} config={props.film.videoConfig} />;
}
