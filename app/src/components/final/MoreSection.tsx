import { useState } from "react";
import type { Film } from "../../data/types";
import { finalChecks } from "../../lib/finalChecks";

/** Why the user should look below the description, or null when all of it is fine. */
export function releaseAttention(film: Film): string | null {
  if (!film.hasFinal) return null;
  const { freshness, verify } = finalChecks(film);
  if (freshness.tone === "run") return freshness.label;
  return verify.tone === "run" ? verify.short : null;
}

/** Checks and tools: closed while there is nothing to do there. */
export function MoreSection({ film, children }: { film: Film; children: React.ReactNode }) {
  const attention = releaseAttention(film);
  const [open, setOpen] = useState(attention !== null);
  return (
    <details className="relmore" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <b>Checks and tools</b>
        {attention ? <span data-tone="run">{attention}</span> : null}
      </summary>
      {children}
    </details>
  );
}
