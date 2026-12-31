import { useRef } from "react";
import { cropNumbers, positiveInteger, type VideoDraft } from "../../lib/videoForm";
import { activeSize, sizeForHeight, sizeForWidth, targetAfterCropChange, type Crop } from "../../lib/videoGeometry";
import { Button } from "../Button";
import { Field } from "../Field";
import type { CheckedVideoCardProps } from "./types";

interface GeometryCardProps extends CheckedVideoCardProps {
  onViewSource: () => void;
  onPreviewCrop: (crop: Crop, width: number, height: number, resize: string) => void;
}

const SIDES = ["Left", "Right", "Top", "Bottom"];

export function GeometryCard({
  film,
  draft,
  setDraft,
  check,
  previewReason,
  onViewSource,
  onPreviewCrop,
}: GeometryCardProps) {
  const source = film.sourceInfo;
  const { crop, active, target, automatic } = check;
  const scan = film.videoConfig?.cropScan;
  const cuts = scan && crop ? crop.some((side, index) => side > scan.crop[index] + 1) : false;
  /** The crop the size belongs to, also while a side is being retyped and is empty for a moment. */
  const sizedCrop = useRef(crop);
  if (crop) sizedCrop.current = crop;
  const custom =
    automatic && target && (automatic.width !== target.width || automatic.height !== target.height);

  const setSide = (index: number, value: string) =>
    setDraft((current) => {
      const sides = [...current.crop] as VideoDraft["crop"];
      sides[index] = value;
      const next = { ...current, crop: sides };
      const before = cropNumbers(current.crop) ?? sizedCrop.current;
      const after = cropNumbers(sides);
      const size =
        source && before && after
          ? targetAfterCropChange(source, before, after, {
              width: Number(current.width),
              height: Number(current.height),
            })
          : null;
      return size ? { ...next, width: String(size.width), height: String(size.height) } : next;
    });

  /** The other side follows, so the picture keeps its shape. */
  const setSize = (side: "width" | "height", value: string) =>
    setDraft((current) => {
      const sides = cropNumbers(current.crop);
      const area = source && sides ? activeSize(source, sides) : null;
      const number = positiveInteger(value);
      const size =
        area && number ? (side === "width" ? sizeForWidth(area, number) : sizeForHeight(area, number)) : null;
      return {
        ...current,
        ...(size ? { width: String(size.width), height: String(size.height) } : {}),
        [side]: value,
      };
    });

  return (
    <section className="card videocard">
      <h2>Crop &amp; size</h2>
      <div className="cropgrid">
        {SIDES.map((label, index) => (
          <Field key={label} label={label} htmlFor={`video-crop-${label}`}>
            <input
              id={`video-crop-${label}`}
              className="inp"
              value={draft.crop[index]}
              inputMode="numeric"
              onChange={(event) => setSide(index, event.target.value)}
              spellCheck={false}
            />
          </Field>
        ))}
      </div>
      <div className="videogeo">
        <Field label="Width" htmlFor="video-width">
          <input
            id="video-width"
            className="inp"
            value={draft.width}
            inputMode="numeric"
            onChange={(event) => setSize("width", event.target.value)}
            spellCheck={false}
          />
        </Field>
        <Field label="Height" htmlFor="video-height">
          <input
            id="video-height"
            className="inp"
            value={draft.height}
            inputMode="numeric"
            onChange={(event) => setSize("height", event.target.value)}
            spellCheck={false}
          />
        </Field>
      </div>
      <div className="cropmeta">
        <span>
          Picture after crop <b>{active ? `${active.width}×${active.height}` : "—"}</b>
        </span>
        {custom ? (
          <>
            <span>
              Automatic size <b>{`${automatic.width}×${automatic.height}`}</b>
            </span>
            <button
              type="button"
              className="linkbutton"
              onClick={() =>
                setDraft((current) => ({
                  ...current,
                  width: String(automatic.width),
                  height: String(automatic.height),
                }))
              }
            >
              Use automatic size
            </button>
          </>
        ) : null}
      </div>
      {scan && cuts ? (
        <p className="cropnote is-warn">
          This crop cuts picture that some scenes have. Measured: {scan.crop.join(", ")} (left, right, top, bottom).
        </p>
      ) : (
        scan?.notes.map((note) => (
          <p key={note} className="cropnote">
            {note[0].toUpperCase() + note.slice(1)}.
          </p>
        ))
      )}
      <div className="cropactions">
        <Button
          size="sm"
          disabled={Boolean(previewReason)}
          title={previewReason ?? "Open the uncropped picture in VSView."}
          onClick={onViewSource}
        >
          View source
        </Button>
        <Button
          size="sm"
          disabled={Boolean(previewReason) || !crop || !active || !target}
          title={previewReason ?? "Compare before and after crop in VSView with the values above. Nothing is saved."}
          onClick={() => {
            if (crop && target) onPreviewCrop(crop, target.width, target.height, draft.resize);
          }}
        >
          Before/after crop
        </Button>
      </div>
    </section>
  );
}
