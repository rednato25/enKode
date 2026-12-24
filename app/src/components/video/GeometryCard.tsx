import { useRef } from "react";
import { cropNumbers, positiveInteger, RESIZE_KERNELS, type VideoDraft } from "../../lib/videoForm";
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
  blockedReason,
  onViewSource,
  onPreviewCrop,
}: GeometryCardProps) {
  const source = film.sourceInfo;
  const { crop, active, target, automatic } = check;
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
        <Field label="Resize" htmlFor="video-resize">
          <select
            id="video-resize"
            className="inp"
            value={draft.resize}
            onChange={(event) => setDraft((current) => ({ ...current, resize: event.target.value }))}
          >
            {RESIZE_KERNELS.map((kernel) => (
              <option key={kernel}>{kernel}</option>
            ))}
          </select>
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
      <div className="cropactions">
        <Button
          size="sm"
          disabled={Boolean(blockedReason)}
          title={blockedReason ?? "Open the uncropped picture in VSView."}
          onClick={onViewSource}
        >
          View source
        </Button>
        <Button
          size="sm"
          disabled={Boolean(blockedReason) || !crop || !active || !target}
          title={blockedReason ?? "Compare before and after crop in VSView with the values above. Nothing is saved."}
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
