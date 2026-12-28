import { useState } from "react";
import type { Film, VideoConfig } from "../data/types";
import { AdvancedEncoderDialog } from "../components/AdvancedEncoderDialog";
import { Button } from "../components/Button";
import { DeinterlaceCard } from "../components/video/DeinterlaceCard";
import { EmptyState } from "../components/EmptyState";
import { EdgesCard } from "../components/video/EdgesCard";
import { GeometryCard } from "../components/video/GeometryCard";
import { HdrCard } from "../components/video/HdrCard";
import { RateCard } from "../components/video/RateCard";
import { TuneCard } from "../components/video/TuneCard";
import { useEditorRegistration } from "../lib/editorGuard";
import { defaultTune } from "../lib/encoderOptions";
import { hdrSummary } from "../lib/hdrInfo";
import { useRebasedDraft } from "../lib/rebaseDraft";
import { checkVideoDraft, videoDraft } from "../lib/videoForm";
import type { Crop } from "../lib/videoGeometry";

interface VideoScreenProps {
  film: Film;
  busy: boolean;
  blockedReason?: string;
  onSave: (pairs: string[]) => Promise<boolean>;
  onRunEdges: () => void;
  onClearEdges: () => void;
  onViewEdges: () => void;
  onViewSource: () => void;
  onPreviewCrop: (crop: Crop, width: number, height: number, resize: string) => void;
  onAnalyzeDeinterlace: () => void;
  onAnalyzeDeinterlaceThorough: () => void;
  onApplyDeinterlace: () => void;
  onPreviewDeinterlace: () => void;
}

interface VideoFormProps extends VideoScreenProps {
  config: VideoConfig;
}

function VideoForm({
  film,
  config,
  busy,
  blockedReason,
  onSave,
  onRunEdges,
  onClearEdges,
  onViewEdges,
  onViewSource,
  onPreviewCrop,
  onAnalyzeDeinterlace,
  onAnalyzeDeinterlaceThorough,
  onApplyDeinterlace,
  onPreviewDeinterlace,
}: VideoFormProps) {
  const { draft, setDraft, discard } = useRebasedDraft(videoDraft(config));
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);

  const check = checkVideoDraft(film, config, draft);
  const { errors, warnings, pairs } = check;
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
  const card = { film, draft, setDraft, check, blockedReason };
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
          <Button variant="ghost" disabled={locked} onClick={() => setShowAdvanced(true)}>
            Advanced settings…
          </Button>
          <Button variant="ghost" disabled={locked || !dirty} onClick={discard}>
            Discard
          </Button>
          <Button variant="primary" disabled={!canSave} title="Save (Ctrl+S)" onClick={() => void save()}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>

      {problems.length || errors.length || warnings.length ? (
        <div className="formmessages">
          {[...problems, ...errors].map((error) => (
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
          <div className="videocol">
            <DeinterlaceCard
              film={film}
              draft={draft}
              setDraft={setDraft}
              check={check}
              blockedReason={blockedReason}
              dirty={dirty}
              onAnalyze={onAnalyzeDeinterlace}
              onAnalyzeThorough={onAnalyzeDeinterlaceThorough}
              onApply={onApplyDeinterlace}
              onPreview={onPreviewDeinterlace}
            />
            <GeometryCard {...card} onViewSource={onViewSource} onPreviewCrop={onPreviewCrop} />
            <EdgesCard
              {...card}
              dirty={dirty}
              onRunEdges={onRunEdges}
              onClearEdges={onClearEdges}
              onViewEdges={onViewEdges}
            />
          </div>
          <div className="videocol">
            <RateCard {...card} />
            {film.hasHdr ? <HdrCard {...card} /> : null}
            <TuneCard {...card} />
          </div>
        </div>
      </fieldset>
      {showAdvanced ? (
        <AdvancedEncoderDialog
          film={film}
          tune={draft.tune}
          extra={draft.x265Extra}
          errors={errors}
          warnings={warnings}
          canSave={canSave}
          preview={pairs.length ? `film set --vpy --dir "${film.path ?? "<film>"}" ${pairs.join(" ")}` : ""}
          onTuneChange={(key, value) =>
            setDraft((current) => ({ ...current, tune: { ...current.tune, [key]: value } }))
          }
          onExtraChange={(value) => setDraft((current) => ({ ...current, x265Extra: value }))}
          onReset={() =>
            setDraft((current) => ({
              ...current,
              x265Extra: "",
              tune: { ...current.tune, ...defaultTune(film.codec, film.tier) },
            }))
          }
          onSave={() => {
            void save();
            setShowAdvanced(false);
          }}
          onClose={() => setShowAdvanced(false)}
        />
      ) : null}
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
