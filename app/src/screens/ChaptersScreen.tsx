import { forwardRef, useEffect, useImperativeHandle, useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import type { Film } from "../data/types";
import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { errorText } from "../lib/errors";
import { useToast } from "../components/Toast";
import { IS_DESKTOP, extractChaptersXml, readChapterFiles, writeChapterFiles } from "../lib/bridge";
import { outputVideo } from "../lib/deinterlace";
import {
  cloneChapterDraft,
  compareQpText,
  emptyChapterDraft,
  formatChapterTime,
  makeChapterUid,
  parseChapterTime,
  parseChapterXml,
  serializeChapterXml,
  validateChapterDraft,
  type ChapterDraft,
  type ChapterRow,
} from "../lib/chapters";

interface ChaptersScreenProps {
  film: Film;
  busy: boolean;
  toolsDir: string;
  onSaved: () => void | Promise<void>;
  onStateChange?: (state: { dirty: boolean; canSave: boolean }) => void;
}

export interface ChaptersEditorHandle {
  dirty: boolean;
  canSave: boolean;
  save: () => Promise<boolean>;
  discard: () => void;
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function canonicalXml(draft: ChapterDraft): string {
  const starts: Record<string, number> = {};
  for (const row of draft.rows) {
    const ns = parseChapterTime(row.start);
    if (ns === null) throw new Error(`Invalid start in saved chapter ${row.name || row.key}.`);
    starts[row.key] = ns;
  }
  return serializeChapterXml(draft, starts);
}

function newChapterRow(draft: ChapterDraft, fps: number | null, totalFrames?: number): ChapterRow {
  const rows = draft.rows;
  const starts = rows
    .map((row) => parseChapterTime(row.start))
    .filter((value): value is number => value !== null);
  let startNs = 0;
  if (starts.length) {
    const last = starts[starts.length - 1];
    const previous = starts.length > 1 ? starts[starts.length - 2] : null;
    const gap = previous !== null && last > previous ? last - previous : 60_000_000_000;
    startNs = last + gap;
    if (fps && totalFrames && totalFrames > 0) {
      const maxNs = Math.floor(((totalFrames - 1) / fps) * 1_000_000_000);
      startNs = Math.min(startNs, maxNs);
    }
  }
  const template = rows[rows.length - 1];
  const uid = makeChapterUid();
  const language = template?.language ?? "eng";
  const languageIetf = template ? template.languageIetf : "en";
  return {
    key: `uid-${uid}`,
    uid,
    start: formatChapterTime(startNs),
    name: `Chapter ${rows.length + 1}`,
    language,
    languageIetf,
    flagHidden: "0",
    flagEnabled: "1",
  };
}

export const ChaptersScreen = forwardRef<ChaptersEditorHandle, ChaptersScreenProps>(
function ChaptersScreen(
  { film, busy, toolsDir, onSaved, onStateChange },
  ref,
) {
  const { pushToast } = useToast();
  const [draft, setDraft] = useState<ChapterDraft | null>(null);
  const [baselineDraft, setBaselineDraft] = useState<ChapterDraft | null>(null);
  const [baselineXml, setBaselineXml] = useState<string | null>(null);
  const [savedQpfile, setSavedQpfile] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [operationError, setOperationError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  // The QP file counts the frames of the encode, which deinterlacing can change.
  const { fps, frames: totalFrames } = outputVideo(film);

  useEffect(() => {
    let cancelled = false;
    if (!film.path) {
      setLoadError("This film has no folder on disk.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    setOperationError(null);
    setNotice(null);
    void readChapterFiles(film.path)
      .then((files) => {
        if (cancelled) return;
        const initial = files.xml ? parseChapterXml(files.xml) : emptyChapterDraft();
        const canonical = canonicalXml(initial);
        setDraft(initial);
        setBaselineDraft(cloneChapterDraft(initial));
        setBaselineXml(canonical);
        setSavedQpfile(files.qpfile);
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setDraft(null);
          setLoadError(errorText(caught, "Unknown chapter error"));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [film.path, reloadKey]);

  const validation = useMemo(
    () => (draft ? validateChapterDraft(draft, fps, totalFrames) : null),
    [draft, fps, totalFrames],
  );
  const currentXml = validation?.xml ?? null;
  // Rows that cannot be written yet have no XML. Without chapters, before and now, nothing changed.
  const dirty = Boolean(
    draft &&
      baselineXml !== null &&
      currentXml !== baselineXml &&
      (draft.rows.length > 0 || (baselineDraft?.rows.length ?? 0) > 0),
  );
  const qpComparison = useMemo(
    () =>
      validation?.qpFrames ? compareQpText(savedQpfile, validation.qpFrames) : null,
    [savedQpfile, validation],
  );
  const qpMatches = Boolean(qpComparison?.matches);
  const needsWrite = Boolean(validation?.xml && (dirty || !qpMatches));
  const canSave =
    !busy && !loading && !saving && !importing && Boolean(validation?.xml) && needsWrite;
  const hasEncodedVideo = Boolean(film.hasFinal || film.videoReady);

  /** Said only while qpfile.txt does not fit the chapters. */
  let qp: { tone: "warn" | "bad"; title: string; detail: string } | null = null;
  if (draft?.rows.length && !qpMatches) {
    if (!validation?.qpFrames || !qpComparison) {
      qp = { tone: "bad", title: "No keyframes yet", detail: fps ? "Fix the marked chapters first." : "The frame rate of the film is missing." };
    } else if (dirty) {
      qp = { tone: "warn", title: "Keyframes change on Save", detail: "qpfile.txt is rewritten with the chapters." };
    } else {
      qp = {
        tone: savedQpfile ? "bad" : "warn",
        title: savedQpfile ? "qpfile.txt does not fit the chapters" : "qpfile.txt is missing",
        detail: "Save writes it again.",
      };
    }
  }

  const save = async (): Promise<boolean> => {
    if (!film.path || !draft || !validation?.xml || !validation.qpText) return false;
    if (!canSave) return false;
    setSaving(true);
    setOperationError(null);
    setNotice(null);
    try {
      await writeChapterFiles(film.path, validation.xml, validation.qpText);
      const normalized = validation.normalized ?? draft;
      setDraft(normalized);
      setBaselineDraft(cloneChapterDraft(normalized));
      setBaselineXml(validation.xml);
      setSavedQpfile(validation.qpText);
      setNotice(
        `Saved ${normalized.rows.length} chapters and qpfile.txt.`,
      );
      pushToast(`Chapters saved: ${normalized.rows.length}.`);
      await onSaved();
      return true;
    } catch (caught) {
      const message = errorText(caught, "Unknown chapter error");
      setOperationError(message);
      pushToast(`Chapters: ${message}`);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const discard = () => {
    if (baselineDraft) setDraft(cloneChapterDraft(baselineDraft));
    setOperationError(null);
    setNotice(null);
  };

  useImperativeHandle(ref, () => ({ dirty, canSave, save, discard }));

  useEffect(() => {
    onStateChange?.({ dirty, canSave });
  }, [dirty, canSave, onStateChange]);

  const updateRow = (key: string, patch: Partial<ChapterRow>) => {
    setDraft((current) =>
      current
        ? { ...current, rows: current.rows.map((row) => (row.key === key ? { ...row, ...patch } : row)) }
        : current,
    );
    setOperationError(null);
    setNotice(null);
  };

  const addRow = () => {
    setDraft((current) =>
      current ? { ...current, rows: [...current.rows, newChapterRow(current, fps, totalFrames)] } : current,
    );
    setOperationError(null);
    setNotice(null);
  };

  const removeRow = (key: string) => {
    setDraft((current) =>
      current ? { ...current, rows: current.rows.filter((row) => row.key !== key) } : current,
    );
    setOperationError(null);
    setNotice(null);
  };

  const importFromRemux = async () => {
    if (!IS_DESKTOP || busy || saving || importing) return;
    let selected: string | string[] | null;
    try {
      selected = await open({
        multiple: false,
        directory: false,
        title: "Import chapters from a remux",
        filters: [{ name: "Matroska video", extensions: ["mkv", "mka", "webm"] }],
      });
    } catch (caught) {
      setOperationError(`Could not open the remux picker: ${errorText(caught, "Unknown chapter error")}`);
      return;
    }
    const source = Array.isArray(selected) ? selected[0] : selected;
    if (!source) return;
    setImporting(true);
    setOperationError(null);
    setNotice(null);
    try {
      const importedXml = await extractChaptersXml(toolsDir, source);
      const imported = parseChapterXml(importedXml);
      if (!imported.rows.length) throw new Error("That remux contains no chapters.");
      setDraft(imported);
      setNotice(
        `Loaded ${imported.rows.length} chapters from ${baseName(source)}. Their times come from that remux — review them, then Save. Nothing was written yet.`,
      );
    } catch (caught) {
      setOperationError(`Import failed: ${errorText(caught, "Unknown chapter error")}`);
    } finally {
      setImporting(false);
    }
  };

  const locked = busy || loading || saving || importing;
  const frameRateLabel = fps ? `${fps.toFixed(3)} fps` : "FPS unavailable";

  return (
    <div className="chaptersbody embedded">
      <div className="chaptershead">
        <div>
          <div className="chapterstitle">Chapters</div>
          <div className="chapterssub">
            Saved to chapters.xml. The encoder puts a keyframe at the start of each one.
          </div>
        </div>
        <div className="chaptersactions">
          <Button
            variant="ghost"
            disabled={locked}
            title="Read chapters from another MKV and review the names and times before saving."
            onClick={() => void importFromRemux()}
          >
            {importing ? "Importing…" : "Import from remux…"}
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="chap-loading" role="status">
          Reading chapters.xml and qpfile.txt…
        </div>
      ) : loadError ? (
        <div className="card chap-loaderror" role="alert">
          <div>
            <strong>Could not read the chapters</strong>
            <span>{loadError}</span>
          </div>
          <Button size="sm" onClick={() => setReloadKey((value) => value + 1)}>
            Retry
          </Button>
        </div>
      ) : draft && validation ? (
        <>
          <div className="chapmeta" aria-label="Chapters and QP summary">
            <span className="chapmetaitem">
              <b>{draft.rows.length}</b> {draft.rows.length === 1 ? "chapter" : "chapters"}
            </span>
            <span className="chapmetaitem">{frameRateLabel}</span>
            {qp ? (
              <span className={`chapqpstate ${qp.tone}`} role="status">
                <i aria-hidden="true" />
                <b>{qp.title}</b>
                <span>{qp.detail}</span>
              </span>
            ) : null}
          </div>
          {notice ? (
            <div className="chapnotice" role="status">
              {notice}
            </div>
          ) : null}
          {operationError ? (
            <div className="chap-alert" role="alert">
              {operationError}
            </div>
          ) : null}
          {!fps ? (
            <div className="chap-alert" role="alert">
              The film's frame rate is unavailable. Chapters cannot regenerate qpfile.txt safely.
            </div>
          ) : null}
          {hasEncodedVideo && dirty ? (
            <div className="chapwarning">
              The video is already encoded. New times change the chapters of the next mux; their keyframes need a new encode.
            </div>
          ) : null}
          <section className="card chapterscard" aria-label="Chapter list">
            {draft.rows.length ? (
              <>
                <div className="chaptablehead" aria-hidden="true">
                  <span>#</span>
                  <span>Start time</span>
                  <span>Chapter name</span>
                  <span>Frame</span>
                  <span />
                </div>
                <div className="chaplist">
                  {draft.rows.map((chapter, index) => {
                    const checked = validation.row[chapter.key];
                    const rowErrors = checked?.errors ?? [];
                    const frame = checked?.frame;
                    return (
                      <div
                        className={`chaprow${rowErrors.length ? " has-error" : ""}`}
                        key={chapter.key}
                      >
                        <span className="chapnum mono">{String(index + 1).padStart(2, "0")}</span>
                        <input
                          className="inp mono chapstart"
                          aria-label={`Chapter ${index + 1} start time`}
                          value={chapter.start}
                          disabled={locked}
                          spellCheck={false}
                          aria-invalid={rowErrors.length > 0}
                          onChange={(event) => updateRow(chapter.key, { start: event.target.value })}
                        />
                        <input
                          className="inp chapname"
                          aria-label={`Chapter ${index + 1} name`}
                          value={chapter.name}
                          disabled={locked}
                          placeholder="Chapter name"
                          aria-invalid={rowErrors.some((error) => error.includes("name"))}
                          onChange={(event) => updateRow(chapter.key, { name: event.target.value })}
                        />
                        <span
                          className="chapframe mono"
                          title="Video frame derived from the start time and film frame rate."
                        >
                          {frame !== null && frame !== undefined ? frame : "—"}
                        </span>
                        <span className="chaprowactions">
                          <Button
                            size="sm"
                            variant="ghost"
                            className="chapicon"
                            disabled={locked}
                            title="Remove this chapter from the draft."
                            aria-label={`Remove chapter ${index + 1}`}
                            onClick={() => removeRow(chapter.key)}
                          >
                            <Icon name="close" size={12} />
                          </Button>
                        </span>
                        {rowErrors.length ? (
                          <div className="chapterror" role="alert">
                            {rowErrors.map((error) => (
                              <div key={error}>{error}</div>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </>
            ) : (
              <div className="chapempty">
                <strong>No chapters in the draft</strong>
                <span>
                  Import a named chapter set from another remux, or add the first chapter manually.
                </span>
                <Button size="sm" variant="ghost" disabled={locked} onClick={addRow}>
                  <Icon name="plus" size={13} /> Add first chapter
                </Button>
              </div>
            )}
            {draft.rows.length ? (
              <div className="chaptersfootrow">
                <Button size="sm" variant="ghost" disabled={locked} onClick={addRow}>
                  <Icon name="plus" size={13} /> Add chapter
                </Button>
                <span className="note">
                  Each start must come after the one before it.
                </span>
              </div>
            ) : null}
          </section>
        </>
      ) : null}
    </div>
  );
}
);
