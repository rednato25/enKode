import { useCallback, useRef, useState } from "react";
import type { Film } from "../data/types";
import { Button } from "../components/Button";
import { Field } from "../components/Field";
import { JobLogBar, type JobLogView } from "../components/JobLogBar";
import { Pill } from "../components/Pill";
import { TagFields } from "../components/tags/TagFields";
import { useEditorRegistration } from "../lib/editorGuard";
import { useSmoothWheelScroll } from "../lib/useSmoothWheelScroll";
import { QUEUE_MUX_HINT } from "../lib/queue";
import { DEFAULT_GROUPS, type ReleaseGroups } from "../lib/newFilm";
import { filmTags, tagErrors as findTagErrors, tagPairs, type TagIds } from "../lib/tagForm";
import { loadTagSelection, saveTagSelection, type TagSelection } from "../lib/tagSelection";
import { ChaptersScreen, type ChaptersEditorHandle } from "./ChaptersScreen";

interface MuxScreenProps {
  film: Film;
  busy: boolean;
  blockedReason?: string;
  jobLog?: JobLogView;
  tmdbApiKey: string;
  tvdbApiKey: string;
  toolsDir: string;
  groups?: ReleaseGroups;
  onSave: (pairs: string[]) => Promise<boolean>;
  onMux: () => void;
  /** Set while another film keeps the encoder busy. */
  onQueueMux?: () => void;
  onShowDescription: () => void;
  onRefreshWorkspace: () => void | Promise<void>;
}

function formatKbps(value: number): string {
  return new Intl.NumberFormat("en-US").format(Math.round(value));
}

export function MuxScreen({
  film,
  busy,
  blockedReason,
  jobLog,
  tmdbApiKey,
  tvdbApiKey,
  toolsDir,
  groups = DEFAULT_GROUPS,
  onSave,
  onMux,
  onQueueMux,
  onShowDescription,
  onRefreshWorkspace,
}: MuxScreenProps) {
  useSmoothWheelScroll();
  const [title, setTitle] = useState(film.containerTitle ?? "");
  const savedTags = filmTags(film);
  /** null: the saved IDs. */
  const [tagEdit, setTagEdit] = useState<TagIds | null>(null);
  const tags = tagEdit ?? savedTags;
  const [chapters, setChapters] = useState(film.chapters ?? true);
  const [selection, setSelection] = useState<TagSelection | null>(() => loadTagSelection(film.id));
  const chaptersRef = useRef<ChaptersEditorHandle | null>(null);
  const [chaptersEditor, setChaptersEditor] = useState({ dirty: false, canSave: false });
  const handleChaptersState = useCallback((next: { dirty: boolean; canSave: boolean }) => {
    setChaptersEditor((current) =>
      current.dirty === next.dirty && current.canSave === next.canSave ? current : next,
    );
  }, []);

  const tagErrors = findTagErrors(tags);

  const pairs: string[] = [];
  if (title.trim() !== (film.containerTitle ?? "").trim()) {
    pairs.push(`title=${title.trim()}`);
  }
  pairs.push(...tagPairs(savedTags, tags));
  if (chapters !== (film.chapters ?? true)) {
    pairs.push(`chapters=${chapters ? "true" : "false"}`);
  }

  const suggestedTitle = film.year ? `${film.title} (${film.year})` : "";
  const group = film.group ?? "";
  const expectedTier = groups[group];
  const muxErrors: string[] = [];
  const warnings: string[] = [];

  if (!group) {
    muxErrors.push("Could not find a group in the release name.");
  } else if (!expectedTier) {
    muxErrors.push(`The group in the name is '${group}', not ${Object.keys(groups).join("/")}.`);
  } else if (film.tier && expectedTier !== "any" && expectedTier !== film.tier) {
    muxErrors.push(`The name says ${group} (${expectedTier}) but the tier is ${film.tier}.`);
  }
  if (group && new RegExp(`-${group}v\\d+$`, "i").test(film.release ?? "")) {
    warnings.push(`Versioned name (-${group}vN): only OK if this is the second variant of the release.`);
  }
  const kbps = film.encodeKbps;
  if (film.tier === "compact" && kbps && kbps > 12000) {
    muxErrors.push(`Compact video is ${formatKbps(kbps)} kb/s. Mux will refuse it.`);
  }
  if (film.tier === "transparent" && kbps && kbps <= 12000) {
    warnings.push(`Transparent video is ${formatKbps(kbps)} kb/s. It will appear as Compact.`);
  }
  const encodeDone =
    Boolean(film.hasFinal) || Boolean(film.checklist?.find((item) => item.key === "encode")?.done);
  if (!encodeDone) {
    muxErrors.push("No encoded video. Run encode first.");
  }

  const dirty = pairs.length > 0 || tagErrors.length > 0;
  const combinedDirty = dirty || chaptersEditor.dirty;
  const chapterBlocked = chaptersEditor.dirty && !chaptersEditor.canSave;
  const canSave =
    !busy &&
    tagErrors.length === 0 &&
    !chapterBlocked &&
    (pairs.length > 0 || chaptersEditor.dirty || chaptersEditor.canSave);
  const canMux =
    !busy && (!blockedReason || Boolean(onQueueMux)) && !combinedDirty && tagErrors.length === 0 && muxErrors.length === 0;
  const discardChanges = () => {
    setTitle(film.containerTitle ?? "");
    setTagEdit(null);
    setChapters(film.chapters ?? true);
    chaptersRef.current?.discard();
  };

  const saveChanges = async (): Promise<boolean> => {
    if (!canSave) return false;
    let saved = false;
    if (chaptersEditor.canSave) {
      const chapterSaved = await chaptersRef.current?.save();
      if (chapterSaved === false) return false;
      if (chapterSaved) saved = true;
    }
    if (pairs.length > 0) {
      const tagsSaved = await onSave(pairs);
      if (!tagsSaved) return false;
      saved = true;
    }
    return saved;
  };

  useEditorRegistration({
    dirty: combinedDirty,
    canSave,
    label: "Mux",
    save: saveChanges,
    discard: discardChanges,
  });

  const descriptionAvailable = Boolean(film.descriptionTxt || film.hasFinal);
  const chaptersValue = chapters
    ? film.hasChaptersFile
      ? "chapters.xml"
      : "extracted at mux"
    : "none";

  return (
    <div className="muxbody">
      <div className="muxhead">
        <div>
          <div className="muxtitle">Mux</div>
          <div className="muxsub">Set title, tags, and chapters for the final MKV.</div>
          <JobLogBar jobLog={jobLog} />
        </div>
        <div className="muxactions">
          <Button
            variant="ghost"
            disabled={busy || !descriptionAvailable}
            title={
              descriptionAvailable
                ? "View the generated description"
                : "The description is generated after mux."
            }
            onClick={onShowDescription}
          >
            View description
          </Button>
          <Button
            variant="ghost"
            disabled={busy || !combinedDirty}
            onClick={discardChanges}
          >
            Discard
          </Button>
          <Button
            disabled={!canSave}
            title={
              tagErrors.length
                ? tagErrors.join(" ")
                : chapterBlocked
                  ? "Fix the chapter errors before saving."
                  : "Save tag changes and any chapter/QP changes."
            }
            onClick={() => void saveChanges()}
          >
            Save changes
          </Button>
          <Button
            variant="primary"
            disabled={!canMux}
            title={
              (onQueueMux ? undefined : blockedReason) ??
              (combinedDirty
                ? "Save your changes first."
                : muxErrors.length
                  ? muxErrors.join(" ")
                  : onQueueMux
                    ? QUEUE_MUX_HINT
                    : "Run film mux --no-ask")
            }
            onClick={onQueueMux ?? onMux}
          >
            {onQueueMux ? "Queue mux" : "Run mux"}
          </Button>
        </div>
      </div>

      <div className="muxgrid">
        <section className="card muxcard">
          <h2>Title &amp; tags</h2>
          <div className="form">
            <Field label="Container title" htmlFor="mux-title" className="span2">
              <input
                id="mux-title"
                className="inp"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="Empty: the title of the source"
                spellCheck={false}
              />
            </Field>
          </div>
          {suggestedTitle && title.trim() !== suggestedTitle ? (
            <button type="button" className="linkbtn muxsuggest" onClick={() => setTitle(suggestedTitle)}>
              Use “{suggestedTitle}”
            </button>
          ) : null}
          <TagFields
            film={film}
            idPrefix="mux"
            value={tags}
            selection={selection}
            apiKey={tmdbApiKey}
            tvdbApiKey={tvdbApiKey}
            disabled={busy}
            applyLabel="Save IDs"
            onChange={setTagEdit}
            onPick={(next) => {
              const ids = { imdb: next.imdb, tmdb: next.tmdb, tvdb: next.tvdb };
              setTagEdit(ids);
              setSelection(next);
              saveTagSelection(next);
              // The IDs are chosen: save them now, whatever else is still open on this page.
              const changed = tagPairs(savedTags, ids);
              if (changed.length) void onSave(changed);
            }}
          />
          <label className="check muxchapters">
            <input
              type="checkbox"
              checked={chapters}
              onChange={(event) => setChapters(event.target.checked)}
            />
            Include chapters from <span className="mono">chapters.xml</span>
          </label>
          <div className="videonote">
            {chapters
              ? film.hasChaptersFile
                ? "chapters.xml will be added."
                : "chapters.xml is missing. Mux will extract it from the source."
              : "Chapters will not be added."}
          </div>
        </section>

        <section className="card muxcard">
          <div className="muxcheckhead">
            <h2>Checks</h2>
            <Pill tone={film.hasFinal ? "ok" : "neutral"}>
              {film.hasFinal ? "final MKV" : "no final MKV"}
            </Pill>
          </div>
          {tagErrors.map((error) => (
            <div className="video-error" key={error} role="alert">
              {error}
            </div>
          ))}
          {muxErrors.map((error) => (
            <div className="video-error" key={error} role="alert">
              {error}
            </div>
          ))}
          {warnings.map((warning) => (
            <div className="video-warning" key={warning}>
              {warning}
            </div>
          ))}
          {!tagErrors.length && !muxErrors.length && !warnings.length ? (
            <div className="note">Ready to mux.</div>
          ) : null}
          <div className="muxsum">
            <div>
              <span>Video</span>
              <b>
                {film.codec}, {film.tier ?? "—"},{" "}
                {kbps ? `${formatKbps(kbps)} kb/s` : "unknown bitrate"}
              </b>
            </div>
            <div>
              <span>Audio</span>
              <b>
                {film.audioIncludedCount ?? film.audioCount ?? 0} of {film.audioCount ?? 0} tracks
              </b>
            </div>
            <div>
              <span>Subtitles</span>
              <b>
                {film.subtitleEnabledCount ?? film.subtitleCount ?? 0} of{" "}
                {film.subtitleCount ?? 0} tracks
              </b>
            </div>
            <div>
              <span>Chapters</span>
              <b>{chaptersValue}</b>
            </div>
            <div>
              <span>Description</span>
              <button
                className="linkbtn"
                type="button"
                disabled={!descriptionAvailable}
                onClick={onShowDescription}
              >
                {film.descriptionTxt ? "descriere.txt" : "generated at mux"}
              </button>
            </div>
          </div>
          <div className="videonote video-warnnote">
            {combinedDirty ? "Save changes before mux." : "Mux uses film.json from disk."}
          </div>
        </section>
      </div>
      <ChaptersScreen
        ref={chaptersRef}
        film={film}
        busy={busy}
        toolsDir={toolsDir}
        onSaved={onRefreshWorkspace}
        embedded
        onStateChange={handleChaptersState}
      />
    </div>
  );
}
