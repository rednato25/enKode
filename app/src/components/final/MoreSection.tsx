import { useState } from "react";
import type { Film } from "../../data/types";
import { finalChecks } from "../../lib/finalChecks";
import { filmTags } from "../../lib/tagForm";

/** Why the user should look below the description, or null when all of it is fine. */
export function releaseAttention(film: Film): string | null {
  const { imdb, tmdb } = filmTags(film);
  if (!imdb || !tmdb) return "IDs missing";
  if (!film.hasFinal) return null;
  const { freshness, verify } = finalChecks(film);
  if (freshness.tone === "run") return freshness.label;
  return verify.tone === "run" ? verify.short : null;
}

/** Tags, checks and tools: closed while there is nothing to do there. */
export function MoreSection({ film, children }: { film: Film; children: React.ReactNode }) {
  const attention = releaseAttention(film);
  const [open, setOpen] = useState(attention !== null);
  const { imdb, tmdb, tvdb } = filmTags(film);
  return (
    <details className="relmore" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <b>Tags, checks and tools</b>
        {attention ? <span data-tone="run">{attention}</span> : <span className="mono">{[imdb, tmdb, tvdb].filter(Boolean).join(", ")}</span>}
      </summary>
      {children}
    </details>
  );
}
