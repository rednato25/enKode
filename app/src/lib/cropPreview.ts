import type { Crop } from "./videoGeometry";

/** film.py cropview --source: full frame before crop, preview only. */
export function sourceViewArgs(filmPath: string): string[] {
  return ["cropview", "--dir", filmPath, "--source"];
}

/** film.py cropview with the current draft geometry; it never writes film.json. */
export function cropPreviewArgs(
  filmPath: string,
  crop: Crop,
  width: number,
  height: number,
  resize: string,
): string[] {
  return [
    "cropview",
    "--dir",
    filmPath,
    "--crop",
    crop.join(","),
    "--width",
    String(width),
    "--height",
    String(height),
    "--resize",
    resize,
  ];
}
