import { useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import type { Film } from "../data/types";
import { ChecksSection } from "../components/final/ChecksSection";
import { CompareSection } from "../components/final/CompareSection";
import { MoreSection } from "../components/final/MoreSection";
import { QualityReport } from "../components/QualityReport";
import { ReleaseBar } from "../components/final/ReleaseBar";
import { ReleaseStatus } from "../components/final/ReleaseStatus";
import { TagsSection } from "../components/final/TagsSection";
import { ToolsSection } from "../components/final/ToolsSection";
import { DescriptionSection } from "../components/description/DescriptionSection";
import { useDescription } from "../components/description/useDescription";
import type { BridgeSettings } from "../lib/settings";

export type FinalActionKey =
  | "check"
  | "teste"
  | "compare"
  | "descriere"
  | "plot"
  | "tags"
  | "cll"
  | "verify"
  | "vmaf";

export interface FinalRunOptions {
  extras?: string[];
  baked?: boolean;
  reupscaled?: boolean;
  cllFile?: string;
  cllSet?: boolean;
}

interface FinalScreenProps {
  film: Film;
  films: Film[];
  busy: boolean;
  blockedReason?: string;
  compareRunning?: boolean;
  paths: Pick<BridgeSettings, "python" | "filmPy" | "tmdbApiKey" | "tvdbApiKey">;
  engineFeatures: readonly string[];
  onRun: (action: FinalActionKey, options?: FinalRunOptions) => void;
  onUpdateCompare?: (extras: string[], baked: boolean) => Promise<{ ok: boolean; error?: string }>;
  onPreviewDeinterlace?: () => void;
  onSaveTags: (pairs: string[]) => Promise<boolean>;
  /** A description was written, for the copy in the tracker. */
  onDescriptionSaved: (filmDirs: string[], text: string) => void;
  onOpenFilm: (filmId: string) => void;
}

/** Where each film was scrolled to. */
const scrollPositions = new Map<string, number>();

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="relsection" aria-labelledby={`release-${id}-title`}>
      <h2 id={`release-${id}-title`}>{title}</h2>
      {children}
    </section>
  );
}

/** The release page: everything between a finished mux and the upload. */
export function FinalScreen({
  film,
  films,
  busy,
  blockedReason,
  compareRunning = false,
  paths,
  engineFeatures,
  onRun,
  onUpdateCompare,
  onPreviewDeinterlace,
  onSaveTags,
  onDescriptionSaved,
  onOpenFilm,
}: FinalScreenProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const canUseForm = engineFeatures.includes("describe");
  const tools = useMemo(
    () => ({ python: paths.python, filmPy: paths.filmPy, describe: canUseForm, onSaved: onDescriptionSaved }),
    [canUseForm, onDescriptionSaved, paths.filmPy, paths.python],
  );
  const description = useDescription(film, tools);
  const ready = !description.state.loading;

  // Back to where this film was left, once the form has its height.
  useLayoutEffect(() => {
    const scroller = bodyRef.current?.closest<HTMLElement>(".screen-scroll");
    if (!scroller || !ready) return;
    scroller.scrollTop = scrollPositions.get(film.id) ?? 0;
    const remember = () => scrollPositions.set(film.id, scroller.scrollTop);
    scroller.addEventListener("scroll", remember, { passive: true });
    return () => scroller.removeEventListener("scroll", remember);
  }, [film.id, ready]);

  const locks = { film, busy, blockedReason, onRun };
  return (
    <div className="release" ref={bodyRef}>
      <ReleaseBar description={description}>
        <ReleaseStatus film={film} described={description.state.result} />
      </ReleaseBar>
      <Section id="description" title="Description">
        <DescriptionSection film={film} films={films} description={description} canUseForm={canUseForm} onOpenFilm={onOpenFilm} />
      </Section>
      <Section id="compare" title="Compare and slow.pics">
        <CompareSection
          {...locks}
          compareRunning={compareRunning}
          onUpdateCompare={onUpdateCompare}
          onPreviewDeinterlace={onPreviewDeinterlace}
        />
      </Section>
      {film.encodeResult ? (
        <Section id="quality" title="Encode quality">
          <QualityReport film={film} />
        </Section>
      ) : null}
      <MoreSection film={film}>
      <Section id="tags" title="Tags">
        <TagsSection
          film={film}
          busy={busy}
          blockedReason={blockedReason}
          apiKey={paths.tmdbApiKey}
          tvdbApiKey={paths.tvdbApiKey}
          onSave={onSaveTags}
          onApply={() => onRun("tags")}
        />
      </Section>
      <Section id="checks" title="Quality checks">
        <ChecksSection {...locks} />
      </Section>
      <Section id="tools" title="Tools">
        <ToolsSection {...locks} buildDescription={!canUseForm} />
      </Section>
      </MoreSection>
    </div>
  );
}
