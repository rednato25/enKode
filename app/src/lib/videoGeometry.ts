export interface VideoSize {
  width: number;
  height: number;
}

export type VideoCodec = "x264" | "x265";
export type Crop = [number, number, number, number];

const AUTO_TOLERANCE = 2;

function roundEven(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}

function validSize(size: VideoSize | null | undefined): size is VideoSize {
  return Boolean(
    size &&
      Number.isFinite(size.width) &&
      Number.isFinite(size.height) &&
      size.width > 0 &&
      size.height > 0,
  );
}

export function activeSize(source: VideoSize, crop: Crop): VideoSize | null {
  if (
    !Number.isFinite(source.width) ||
    !Number.isFinite(source.height) ||
    source.width <= 0 ||
    source.height <= 0 ||
    crop.some((value) => !Number.isFinite(value) || value < 0)
  ) {
    return null;
  }
  const width = source.width - crop[0] - crop[1];
  const height = source.height - crop[2] - crop[3];
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

/** A source above 1080p; these encodes always bring it down to 1080p (film.py is_uhd). */
function isUhd(source: VideoSize): boolean {
  return source.width > 2000 || source.height > 1100;
}

/**
 * The size film.py's target_size() gives for a crop, with either codec: the
 * active area, or half of it rounded down to even for a UHD source.
 */
export function autoTargetSize(source: VideoSize, crop: Crop): VideoSize | null {
  const active = activeSize(source, crop);
  if (!active) return null;
  if (isUhd(source)) {
    return {
      width: Math.max(2, Math.floor(active.width / 4) * 2),
      height: Math.max(2, Math.floor(active.height / 4) * 2),
    };
  }
  return active;
}

/** Target height for a manually chosen width, like film.py target_size(width_arg). */
export function sizeForWidth(active: VideoSize, width: number): VideoSize | null {
  if (!validSize(active) || !Number.isFinite(width) || width <= 0) return null;
  return {
    width: Math.round(width),
    height: roundEven((active.height * width) / active.width),
  };
}

/** Target width for a manually chosen height, keeping the active aspect. */
export function sizeForHeight(active: VideoSize, height: number): VideoSize | null {
  if (!validSize(active) || !Number.isFinite(height) || height <= 0) return null;
  return {
    width: roundEven((active.width * height) / active.height),
    height: Math.round(height),
  };
}

export function matchesAutoTarget(
  source: VideoSize,
  crop: Crop,
  target: VideoSize,
  tolerance = AUTO_TOLERANCE,
): boolean {
  const auto = autoTargetSize(source, crop);
  if (!auto || !validSize(target)) return false;
  return (
    Math.abs(target.width - auto.width) <= tolerance &&
    Math.abs(target.height - auto.height) <= tolerance
  );
}

/**
 * New width/height after a crop edit. A target that was the automatic size
 * follows the new crop; a manually resized target keeps its scale relative
 * to the old active area.
 */
export function targetAfterCropChange(
  source: VideoSize,
  previousCrop: Crop,
  nextCrop: Crop,
  target: VideoSize,
): VideoSize | null {
  const previousActive = activeSize(source, previousCrop);
  const nextActive = activeSize(source, nextCrop);
  const nextAuto = autoTargetSize(source, nextCrop);
  if (!previousActive || !nextActive || !nextAuto) return null;
  if (!validSize(target) || matchesAutoTarget(source, previousCrop, target)) {
    return nextAuto;
  }
  return {
    width: roundEven((target.width * nextActive.width) / previousActive.width),
    height: roundEven((target.height * nextActive.height) / previousActive.height),
  };
}
