import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Film } from "../../data/types";
import { formWarnings, missingParts, type FormWarnings } from "../../lib/descriptionHints";
import {
  descriptionSession,
  type DescriptionSession,
  type DescriptionState,
  type DescriptionTools,
} from "../../lib/descriptionSession";
import { composeText, normalText, placeholderLines } from "../../lib/descriptionText";

export interface DescriptionController {
  session: DescriptionSession;
  state: DescriptionState;
  /** What Copy puts on the clipboard now. */
  text: string;
  warnings: FormWarnings | null;
  missing: string[];
  copied: "no" | "yes" | "failed";
  copy: () => Promise<void>;
}

/** Everything of the film that the generated rows depend on, besides the text. */
function filmKey(film: Film): string {
  return JSON.stringify([
    film.slowPicsLinks,
    film.compare,
    film.hasFinal,
    film.encodeKbps,
    film.encodeFinishedAt,
    film.finalFreshness?.mux_key_saved,
    film.chapters,
    film.plotFiles,
    film.videoConfig?.edges,
    film.videoConfig?.max_cll,
    film.audio?.map((track) => [track.engine, track.fmt, track.bitrate, track.downmix, track.commentary]),
  ]);
}

export function useDescription(film: Film, tools: DescriptionTools): DescriptionController {
  const session = descriptionSession(film.path ?? film.id);
  session.tools = tools;
  const state = useSyncExternalStore(session.subscribe, session.getState);
  const key = `${tools.describe}|${filmKey(film)}`;
  const diskText = film.descriptionTxt;

  useEffect(() => {
    if (film.path) session.follow(key, diskText);
  }, [session, film.path, key, diskText]);

  // Leaving the tab, the film or the window saves what is still waiting.
  useEffect(() => {
    const flush = () => {
      if (session.dirty()) void session.flush();
    };
    window.addEventListener("blur", flush);
    return () => {
      window.removeEventListener("blur", flush);
      flush();
    };
  }, [session]);

  const { result, base, draft, mode } = state;
  const text = useMemo(() => {
    if (mode === "text") return state.text;
    return result && base && draft ? composeText(normalText(result.text), base, draft) : normalText(diskText);
  }, [base, diskText, draft, mode, result, state.text]);

  const warnings = useMemo(
    () => (mode === "form" && result && base && draft ? formWarnings(draft, base, result.warnings, result.memory) : null),
    [base, draft, mode, result],
  );
  const missing = useMemo(() => {
    if (warnings) return missingParts(warnings);
    const lines = placeholderLines(text);
    return lines.length ? [`a value for the placeholder on line ${lines.join(", ")}`] : [];
  }, [text, warnings]);

  const [copied, setCopied] = useState<DescriptionController["copied"]>("no");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = useCallback(async () => {
    window.clearTimeout(timer.current);
    try {
      // Straight from the click: after a wait the browser may refuse the clipboard.
      await navigator.clipboard.writeText(text);
      setCopied("yes");
    } catch {
      setCopied("failed");
    }
    timer.current = window.setTimeout(() => setCopied("no"), 4000);
    const now = session.getState();
    // The file must hold what was copied, also when nobody edited a row.
    if (now.mode === "form" && now.result) void session.flush(normalText(now.result.current) !== text);
    else if (session.dirty()) void session.flush();
  }, [session, text]);

  return { session, state, text, warnings, missing, copied, copy };
}
