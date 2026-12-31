import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Film } from "../data/types";
import {
  openFolder,
  readTrackerFiles,
  writeTrackerFile,
} from "../lib/bridge";
import { openExternal } from "../lib/openExternal";
import {
  matchesTrackerFilter,
  mergeTrackerDatabase,
  parseTrackerDatabase,
  serializeTrackerDatabase,
  trackerTimestamp,
  type TrackerDatabase,
  type TrackerEntry,
  type TrackerFilter,
} from "../lib/tracker";
import { errorText } from "../lib/errors";
import { Button } from "./Button";
import { EmptyState } from "./EmptyState";
import { Icon } from "./Icon";
import { Modal } from "./Modal";
import { Pill } from "./Pill";
import { Segmented } from "./Segmented";

interface TrackerDialogProps {
  workDir: string;
  films: Film[];
  foldersKnown: boolean;
  /** Show the release page of a film. */
  onOpenRelease: (filmId: string) => void;
  onClose: () => void;
}

type SaveState = "idle" | "saving" | "saved" | "error";

function displayDate(value?: string | null): string {
  if (!value) return "—";
  const date = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (date) return `${date[1]}-${date[2]}-${date[3]}`;
  return value;
}

function statusTone(entry: TrackerEntry): "ok" | "run" | "bad" | "neutral" {
  if (entry.uploadedAt) return "ok";
  if (entry.folderExists === false) return "bad";
  if (entry.finalExists) return "ok";
  return "neutral";
}

function statusLabel(entry: TrackerEntry): string {
  if (entry.uploadedAt) return "Uploaded";
  if (entry.folderExists === false) return "Folder missing";
  if (entry.finalExists) return "Final ready";
  if (entry.folderPath) return "In progress";
  return "History";
}

function rowMeta(entry: TrackerEntry): string {
  if (entry.uploadedAt) return `Uploaded ${displayDate(entry.uploadedAt)}`;
  if (entry.folderExists === false) {
    return entry.muxedAt ? `Folder missing, ${displayDate(entry.muxedAt)}` : "Folder missing";
  }
  if (entry.finalExists) {
    return entry.muxedAt ? `Final, ${displayDate(entry.muxedAt)}` : "Final ready";
  }
  if (entry.muxedAt) return `Muxed ${displayDate(entry.muxedAt)}`;
  if (entry.createdAt) return `Created ${displayDate(entry.createdAt)}`;
  return "History";
}

function rateLabel(entry: TrackerEntry): string {
  const parts: string[] = [];
  if (entry.crf !== null && entry.crf !== undefined) parts.push(`CRF ${entry.crf}`);
  else if (entry.rc === "2pass" && entry.bitrate) parts.push(`2-pass ${entry.bitrate} kb/s`);
  if (entry.encodedKbps) parts.push(`encoded ${Math.round(entry.encodedKbps)} kb/s`);
  return parts.join(", ") || "—";
}

function tagLabel(entry: TrackerEntry): string {
  return [entry.tags?.imdb, entry.tags?.tmdb, entry.tags?.tvdb].filter(Boolean).join(" / ") || "—";
}

const FILTERS: { value: TrackerFilter; label: string; title: string }[] = [
  { value: "all", label: "All", title: "Every release on record" },
  { value: "open", label: "Not uploaded", title: "In the work folder and not marked as uploaded" },
  { value: "month", label: "This month", title: "Uploaded, muxed or encoded this month" },
];

export function TrackerDialog({ workDir, films, foldersKnown, onOpenRelease, onClose }: TrackerDialogProps) {
  const [database, setDatabase] = useState<TrackerDatabase | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<TrackerFilter>("all");
  const [copied, setCopied] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const databaseRef = useRef<TrackerDatabase | null>(null);
  const mountedRef = useRef(true);
  const saveTimerRef = useRef<number | null>(null);
  const writeChainRef = useRef<Promise<void>>(Promise.resolve());
  const initialFilmsRef = useRef(films);
  const initialFoldersKnownRef = useRef(foldersKnown);

  const enqueueWrite = useCallback(
    (next: TrackerDatabase, report: boolean) => {
      const payload = serializeTrackerDatabase(next);
      if (report) {
        setSaveState("saving");
        setSaveError(null);
      }
      writeChainRef.current = writeChainRef.current
        .catch(() => undefined)
        .then(() => writeTrackerFile(workDir, payload))
        .then(() => {
          if (report && mountedRef.current) setSaveState("saved");
        })
        .catch((caught: unknown) => {
          if (report && mountedRef.current) {
            setSaveState("error");
            setSaveError(errorText(caught, "Could not update the tracker."));
          }
        });
    },
    [workDir],
  );

  const commit = useCallback(
    (next: TrackerDatabase, delay = 350) => {
      databaseRef.current = next;
      setDatabase(next);
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (delay <= 0) {
        enqueueWrite(next, true);
        return;
      }
      setSaveState("saving");
      setSaveError(null);
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        const latest = databaseRef.current;
        if (latest) enqueueWrite(latest, true);
      }, delay);
    },
    [enqueueWrite],
  );

  const flushNow = useCallback(() => {
    if (saveTimerRef.current === null) return;
    window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
    const latest = databaseRef.current;
    if (latest) enqueueWrite(latest, true);
  }, [enqueueWrite]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        const latest = databaseRef.current;
        if (latest) enqueueWrite(latest, false);
      }
    };
  }, [enqueueWrite]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const files = await readTrackerFiles(workDir);
        const existing = parseTrackerDatabase(files.tracker);
        const merged = mergeTrackerDatabase(
          existing,
          initialFilmsRef.current,
          files.releases,
          new Date().toISOString(),
          initialFoldersKnownRef.current,
        );
        if (cancelled) return;
        databaseRef.current = merged.database;
        setDatabase(merged.database);
        setSelectedId((current) => {
          if (current && merged.database.entries.some((entry) => entry.id === current)) {
            return current;
          }
          const newest = [...merged.database.entries].sort(
            (left, right) => trackerTimestamp(right) - trackerTimestamp(left),
          )[0];
          return newest?.id ?? null;
        });
        setSaveState(merged.changed ? "saving" : "saved");
        if (merged.changed) enqueueWrite(merged.database, true);
        setLoading(false);
      } catch (caught) {
        if (!cancelled) {
          setError(errorText(caught, "Could not update the tracker."));
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // The tracker is loaded once per opening; the App refreshes films in the background.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workDir]);

  const sorted = useMemo(() => {
    if (!database) return [];
    return [...database.entries].sort((left, right) => trackerTimestamp(right) - trackerTimestamp(left));
  }, [database]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const now = new Date();
    const chosen = sorted.filter((entry) => matchesTrackerFilter(entry, filter, now));
    if (!needle) return chosen;
    return chosen.filter((entry) =>
      [
        entry.title,
        entry.year,
        entry.name,
        entry.source,
        entry.codec,
        entry.tier,
        entry.group,
        entry.audio,
        entry.description,
        entry.tags?.imdb,
        entry.tags?.tmdb,
        entry.tags?.tvdb,
        ...(entry.slowpics ?? []),
        entry.folderPath,
        statusLabel(entry),
      ]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(needle)),
    );
  }, [filter, query, sorted]);

  const selected = database?.entries.find((entry) => entry.id === selectedId) ?? null;
  /** The film behind the record; its description is edited on the release page. */
  const film = selected ? films.find((item) => (item.release ?? item.id) === selected.id) : undefined;

  const updateDescription = (description: string) => {
    if (!database || !selected) return;
    const now = new Date().toISOString();
    commit({
      ...database,
      entries: database.entries.map((entry) =>
        entry.id === selected.id
          ? { ...entry, description, descriptionUpdatedAt: now }
          : entry,
      ),
    });
  };

  const toggleUploaded = () => {
    if (!database || !selected) return;
    const uploadedAt = selected.uploadedAt ? undefined : new Date().toISOString();
    commit(
      {
        ...database,
        entries: database.entries.map((entry) =>
          entry.id === selected.id ? { ...entry, uploadedAt } : entry,
        ),
      },
      0,
    );
  };

  const copyDescription = async () => {
    if (!selected) return;
    try {
      await navigator.clipboard.writeText(selected.description.replace(/\r\n/g, "\n"));
      setCopied(selected.id);
    } catch {
      setSaveState("error");
      setSaveError("The clipboard refused the text. Select it below and press Ctrl+C.");
    }
  };

  const openSelectedFolder = () => {
    if (!selected?.folderPath) return;
    void openFolder(selected.folderPath).catch((caught: unknown) => {
      setSaveState("error");
      setSaveError(`Could not open the folder: ${errorText(caught, "Could not update the tracker.")}`);
    });
  };

  const close = () => {
    flushNow();
    onClose();
  };

  return (
    <Modal labelledBy="tracker-title" onClose={close} className="tracker-modal">
      <div className="mhead">
        <h2 id="tracker-title">Tracker</h2>
        <span className="hint">Local release database</span>
        <button className="x" type="button" aria-label="Close" onClick={close}>
          <Icon name="close" size={15} strokeWidth={2} />
        </button>
      </div>
      <div className="mbody">
        {loading ? (
          <div className="trackerstate">Reading local tracker…</div>
        ) : error ? (
          <div className="video-error" role="alert">
            {error}
          </div>
        ) : (
          <div className="trackerbody">
            <div className="trackercol">
              <input
                className="inp trackersearch"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search title, release, description"
                aria-label="Search tracker"
                spellCheck={false}
              />
              <Segmented options={FILTERS} value={filter} onChange={(value) => setFilter(value as TrackerFilter)} label="Show" />
              <div className="trackercount">
                {visible.length} of {sorted.length} records
              </div>
              <div className="trackerlist" aria-label="Tracker records">
                {visible.length ? (
                  visible.map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      className={`trackerrow${entry.id === selectedId ? " active" : ""}`}
                      onClick={() => setSelectedId(entry.id)}
                    >
                      <span className="trackerrowtitle">
                        {entry.title}
                        {entry.year ? ` (${entry.year})` : ""}
                      </span>
                      <span className="trackerrowrelease" title={entry.name}>
                        {entry.name}
                      </span>
                      <span className="trackerrowmeta">{rowMeta(entry)}</span>
                    </button>
                  ))
                ) : (
                  <div className="trackerempty">
                    {query.trim() ? "No records match the search." : filter === "open" ? "Everything in the work folder is uploaded." : "Nothing this month."}
                  </div>
                )}
              </div>
            </div>
            <div className="trackerdetail">
              {selected ? (
                <>
                  <div className="trackerheading">
                    <div>
                      <h3>
                        {selected.title}
                        {selected.year ? ` (${selected.year})` : ""}
                      </h3>
                      <div className="trackerreleaseline">{selected.name}</div>
                    </div>
                    <Pill tone={statusTone(selected)}>{statusLabel(selected)}</Pill>
                  </div>

                  <div className="trackeractions">
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={!selected.description.trim()}
                      title={selected.description.trim() ? "Copy the description" : "This record has no description."}
                      onClick={() => void copyDescription()}
                    >
                      {copied === selected.id ? "Copied" : "Copy BBCode"}
                    </Button>
                    {film ? (
                      <Button size="sm" onClick={() => { flushNow(); onOpenRelease(film.id); }}>
                        Open release page
                      </Button>
                    ) : null}
                    {selected.uploadedAt ? (
                      <Button size="sm" variant="ghost" onClick={toggleUploaded}>
                        Clear uploaded date
                      </Button>
                    ) : (
                      <Button size="sm" onClick={toggleUploaded}>
                        Mark uploaded
                      </Button>
                    )}
                    {selected.folderPath && selected.folderExists !== false ? (
                      <Button size="sm" variant="ghost" onClick={openSelectedFolder}>
                        Open folder
                      </Button>
                    ) : null}
                  </div>

                  <div className="trackerdates">
                    <div>
                      <span>Created</span>
                      <b>{displayDate(selected.createdAt)}</b>
                    </div>
                    <div>
                      <span>Encoded</span>
                      <b>{displayDate(selected.encodedAt)}</b>
                    </div>
                    <div>
                      <span>Muxed</span>
                      <b>{displayDate(selected.muxedAt)}</b>
                    </div>
                    <div>
                      <span>Uploaded</span>
                      <b>{displayDate(selected.uploadedAt)}</b>
                    </div>
                  </div>

                  <div className="trackermeta">
                    <div>
                      <span>Source</span>
                      <b>{selected.source || "—"}</b>
                    </div>
                    <div>
                      <span>Codec</span>
                      <b>
                        {[selected.codec, selected.tier, selected.group].filter(Boolean).join(" / ") ||
                          "—"}
                      </b>
                    </div>
                    <div>
                      <span>Rate</span>
                      <b>{rateLabel(selected)}</b>
                    </div>
                    <div>
                      <span>Audio</span>
                      <b>{selected.audio || "—"}</b>
                    </div>
                    <div className="trackerwide">
                      <span>IDs</span>
                      <b>{tagLabel(selected)}</b>
                    </div>
                    <div className="trackerwide">
                      <span>Slow.pics</span>
                      {selected.slowpics?.length ? (
                        <div className="trackerlinklist">
                          {selected.slowpics.map((url) => (
                            <button
                              key={url}
                              type="button"
                              className="linkbtn"
                              title={url}
                              onClick={() => void openExternal(url)}
                            >
                              {url}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <b>—</b>
                      )}
                    </div>
                    <div className="trackerwide">
                      <span>Folder</span>
                      <b className="mono">
                        {selected.folderPath
                          ? selected.folderExists === false
                            ? `${selected.folderPath} (missing)`
                            : selected.folderPath
                          : "No folder record"}
                      </b>
                    </div>
                  </div>

                  <div className="trackerdeschead">
                    <label htmlFor="tracker-description">Description</label>
                    <span className={`trackersavestate${saveState === "error" ? " error" : ""}`}>
                      {saveState === "saving"
                        ? "Saving…"
                        : saveState === "error"
                          ? "Not saved"
                          : "Saved"}
                    </span>
                  </div>
                  <textarea
                    id="tracker-description"
                    className="inp trackerdesc"
                    value={selected.description}
                    readOnly={Boolean(film)}
                    onChange={(event) => updateDescription(event.target.value)}
                    onBlur={flushNow}
                    spellCheck={false}
                    placeholder="Description for this release."
                  />
                  <div className="trackernote">
                    {film
                      ? "This is the film's own text. Edit it on the release page."
                      : "The folder is gone, so this copy can be edited here. It is saved as you type."}
                    {selected.descriptionUpdatedAt && !film
                      ? ` Edited ${displayDate(selected.descriptionUpdatedAt)}.`
                      : ""}
                  </div>
                  {saveState === "error" && saveError ? (
                    <div className="video-error" role="alert">
                      {saveError}
                    </div>
                  ) : null}
                </>
              ) : sorted.length ? (
                <EmptyState
                  compact
                  icon="info"
                  title="Select a record"
                  description="Pick a film from the list to see its details."
                />
              ) : (
                <EmptyState
                  compact
                  icon="film"
                  title="No tracker records yet"
                  description="Open films in this work folder to add them."
                />
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
