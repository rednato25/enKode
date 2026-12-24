import { openUrl } from "@tauri-apps/plugin-opener";
import { IS_DESKTOP } from "./bridge";

export async function openExternal(url: string): Promise<void> {
  if (!url) return;
  if (IS_DESKTOP) {
    await openUrl(url);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export function imdbUrl(value: string): string | null {
  const id = value.trim();
  return /^tt\d+$/.test(id) ? `https://www.imdb.com/title/${id}/` : null;
}

export function tmdbUrl(value: string): string | null {
  const id = value.trim();
  return /^(movie|tv)\/\d+$/.test(id) ? `https://www.themoviedb.org/${id}` : null;
}

export function tvdbUrl(value: string): string | null {
  const id = value.trim();
  if (/^movies\/\d+$/.test(id)) {
    return `https://thetvdb.com/dereferrer/movie/${id.slice("movies/".length)}`;
  }
  if (/^\d+$/.test(id)) return `https://thetvdb.com/dereferrer/series/${id}`;
  return null;
}
