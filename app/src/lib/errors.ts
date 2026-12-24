/**
 * The text to show for a caught value. Tauri commands reject with plain
 * strings; anything that is neither an Error nor a string uses `fallback`.
 */
export function errorText(caught: unknown, fallback = "Unknown error."): string {
  if (caught instanceof Error) return caught.message;
  return typeof caught === "string" ? caught : fallback;
}
