/**
 * The open description of one film: what the engine read, the user's edits, and
 * the autosave. It lives outside React, so a tab or film change loses nothing.
 */
import { runFilmJson, writeFilmDescription } from "./bridge";
import {
  draftFromResult,
  isDescribeResult,
  mergeDraft,
  renumberNotes,
  sameContent,
  toPayload,
  type DescribeResult,
  type DescriptionDraft,
} from "./description";
import { isCurrent, normalText } from "./descriptionText";
import { errorText } from "./errors";

export interface DescriptionTools {
  python: string;
  filmPy: string;
  /** The engine has `film describe`; without it only the text can be edited. */
  describe: boolean;
  /** The new text, and the folders it was written to: one, or every episode of a series. */
  onSaved?: (filmDirs: string[], text: string) => void;
}

/** A chart of the present encode without a slow.pics link (`plots_to_upload` of `film describe --json`). */
export interface PlotToUpload {
  dir: string;
  kind: string;
  label: string;
  /** Part of it is already there; the upload goes on from there. */
  started: boolean;
}

/** What the upload adds to an answer of the engine. Older engines have neither field. */
type UploadAnswer = DescribeResult & { plots_to_upload?: PlotToUpload[]; proof_upload_errors?: string[] };

export function plotsToUpload(result: DescribeResult | null): PlotToUpload[] {
  return (result as UploadAnswer | null)?.plots_to_upload ?? [];
}

export type SaveState = "saved" | "pending" | "saving" | "error";

export interface DescriptionState {
  loading: boolean;
  loadError: string | null;
  /** The last answer of the engine. */
  result: DescribeResult | null;
  /** The rows of `result`; edits are the difference between this and `draft`. */
  base: DescriptionDraft | null;
  draft: DescriptionDraft | null;
  /** `text`: the user edits descriere.txt itself. */
  mode: "form" | "text";
  text: string;
  textBase: string;
  save: SaveState;
  saveError: string | null;
  /** Rows read from the text, waiting for the user to accept them. */
  imported: DescribeResult | null;
  importing: boolean;
  /** Folders of the other episodes, for the next save or import only. */
  importSeries: string[];
  uploading: boolean;
  uploadError: string | null;
  /** Uploaded links that a text edited by hand does not have. */
  linksToAdd: string[];
}

export const SAVE_DELAY_MS = 700;

interface StoredDraft {
  mode: "form" | "text";
  base: DescriptionDraft | null;
  draft: DescriptionDraft | null;
  text: string;
  textBase: string;
}

const STORAGE_PREFIX = "enkode.descriptionDraft.v1:";

function readStored(dir: string): StoredDraft | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + dir.toLowerCase());
    return raw ? (JSON.parse(raw) as StoredDraft) : null;
  } catch {
    return null;
  }
}

export class DescriptionSession {
  private state: DescriptionState = {
    loading: true,
    loadError: null,
    result: null,
    base: null,
    draft: null,
    mode: "form",
    text: "",
    textBase: "",
    save: "saved",
    saveError: null,
    imported: null,
    importing: false,
    importSeries: [],
    uploading: false,
    uploadError: null,
    linksToAdd: [],
  };
  private listeners = new Set<() => void>();
  private timer: number | undefined;
  /** Engine calls of one film run one after the other. */
  private chain: Promise<unknown> = Promise.resolve();
  private loaded = false;
  private reading = false;
  private readAgain = false;
  /** Options of a save that has not succeeded yet, for Retry. */
  private saveArgs: string[] = [];
  tools: DescriptionTools = { python: "", filmPy: "", describe: false };

  constructor(readonly dir: string) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = (): DescriptionState => this.state;

  private set(patch: Partial<DescriptionState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private async describe(args: string[], payload?: string): Promise<DescribeResult> {
    const { python, filmPy } = this.tools;
    const run = this.chain.then(() =>
      runFilmJson<unknown>(python, filmPy, ["describe", "--json", "--dir", this.dir, ...args], { payload }),
    );
    this.chain = run.catch(() => undefined);
    const result = await run;
    if (!isDescribeResult(result)) throw new Error("film.py describe returned something this app does not understand.");
    return result;
  }

  /* ------------------------------------------------------------ reading */

  private seenKey: string | null = null;

  /**
   * Read again when the film changed. `key` stands for everything the rows
   * depend on. A text this session wrote itself is not a change.
   */
  follow(key: string, diskText: string | undefined): void {
    const text = normalText(diskText);
    const known = this.seenKey === key;
    if (known && (text === this.state.textBase || text === this.diskText)) return;
    this.seenKey = key;
    this.diskText = text;
    void this.refresh(diskText);
  }

  /** The text the app showed at the last read; it can be behind what was saved here. */
  private diskText = "";

  /** Read the film, or read it again. Edits stay. `diskText` is descriere.txt as the app knows it. */
  async refresh(diskText: string | undefined): Promise<void> {
    if (!this.tools.describe) {
      this.refreshPlain(diskText);
      return;
    }
    if (this.reading) {
      this.readAgain = true;
      return;
    }
    this.reading = true;
    if (!this.loaded) this.set({ loading: true, loadError: null });
    try {
      const result = await this.describe([]);
      this.take(result);
    } catch (caught) {
      this.set({ loadError: errorText(caught, "Could not read the description.") });
    } finally {
      this.reading = false;
      this.set({ loading: false });
    }
    if (this.readAgain) {
      this.readAgain = false;
      await this.refresh(diskText);
    }
  }

  private refreshPlain(diskText: string | undefined): void {
    const text = normalText(diskText);
    const untouched = this.state.text === this.state.textBase;
    const stored = this.loaded ? null : readStored(this.dir);
    this.loaded = true;
    if (stored?.mode === "text" && stored.text !== text) {
      this.set({ loading: false, mode: "text", text: stored.text, textBase: text, save: "pending" });
      this.schedule();
      return;
    }
    this.set({ loading: false, mode: "text", textBase: text, ...(untouched ? { text } : {}) });
  }

  private take(result: DescribeResult): void {
    const server = draftFromResult(result);
    const current = normalText(result.current);
    if (!this.loaded) {
      this.loaded = true;
      const stored = readStored(this.dir);
      const mode = result.edited_by_hand ? "text" : "form";
      this.set({ result, base: server, draft: server, mode, text: current, textBase: current, loadError: null });
      if (stored?.mode === "form" && mode === "form" && stored.base && stored.draft) {
        this.set({ draft: mergeDraft(stored.base, stored.draft, server) });
      } else if (stored?.mode === "text" && normalText(stored.textBase) === current) {
        this.set({ mode: "text", text: stored.text });
      }
    } else {
      const { base, draft, text, textBase, mode } = this.state;
      const textEdited = text !== textBase;
      this.set({
        result,
        base: server,
        draft: base && draft ? mergeDraft(base, draft, server) : server,
        textBase: current,
        ...(textEdited ? {} : { text: current }),
        // Edited outside the app while the form was open and clean.
        ...(mode === "form" && result.edited_by_hand && !this.formDirty() ? { mode: "text" as const } : {}),
        loadError: null,
      });
    }
    if (this.dirty()) {
      if (this.state.save !== "saving") this.set({ save: "pending" });
      this.schedule();
    } else if (this.state.mode === "form" && result.has_model && result.current !== null && !isCurrent(result) && !result.stale) {
      // A new link or a changed film: the text is the engine's own, so it follows.
      this.set({ save: "pending" });
      this.schedule();
    } else if (this.state.save !== "saving") {
      this.forget();
      this.set({ save: "saved", saveError: null });
    }
  }

  /* ------------------------------------------------------------ editing */

  private formDirty(): boolean {
    const { base, draft } = this.state;
    return Boolean(base && draft && !sameContent(base, draft));
  }

  dirty(): boolean {
    return this.state.mode === "text" ? this.state.text !== this.state.textBase : this.formDirty();
  }

  edit(change: (draft: DescriptionDraft) => DescriptionDraft): void {
    const { draft } = this.state;
    if (!draft) return;
    const next = change(draft);
    if (next === draft) return;
    this.set({ draft: next });
    this.edited();
  }

  editText(text: string): void {
    this.set({ text });
    this.edited();
  }

  private edited(): void {
    if (!this.dirty()) {
      if (this.state.save === "pending" || this.state.save === "error") {
        window.clearTimeout(this.timer);
        this.set({ save: "saved", saveError: null });
        this.forget();
      }
      return;
    }
    this.remember();
    if (this.state.save !== "saving") this.set({ save: "pending", saveError: null });
    this.schedule();
  }

  private remember(): void {
    const { mode, base, draft, text, textBase } = this.state;
    try {
      const stored: StoredDraft = { mode, base, draft, text, textBase };
      window.localStorage.setItem(STORAGE_PREFIX + this.dir.toLowerCase(), JSON.stringify(stored));
    } catch {
      // The draft is still in memory and is saved in a moment.
    }
  }

  private forget(): void {
    try {
      window.localStorage.removeItem(STORAGE_PREFIX + this.dir.toLowerCase());
    } catch {
      // Nothing was stored.
    }
  }

  private schedule(delay = SAVE_DELAY_MS): void {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.flush(), delay);
  }

  /* ------------------------------------------------------------ saving */

  private saving: Promise<boolean> | null = null;

  /** Save now. `force` writes the text even when no row changed. Resolves to false when it failed. */
  async flush(force = false): Promise<boolean> {
    window.clearTimeout(this.timer);
    if (this.saving) {
      const ok = await this.saving;
      if (!ok || (!force && !this.dirty())) return ok;
    }
    if (!force && !this.dirty() && this.state.save === "saved") return true;
    return this.start([]);
  }

  private start(args: string[]): Promise<boolean> {
    if (args.length) this.saveArgs = args;
    const run = (this.state.mode === "text" ? this.saveText() : this.saveForm()).finally(() => {
      if (this.saving === run) this.saving = null;
    });
    this.saving = run;
    return run;
  }

  private async saveForm(): Promise<boolean> {
    const sent = this.state.draft;
    if (!sent) return false;
    this.set({ save: "saving", saveError: null });
    try {
      const result = await this.describe([...this.saveArgs, "--save", "@payload"], JSON.stringify(toPayload(sent)));
      this.saveArgs = [];
      const server = draftFromResult(result);
      const text = normalText(result.current);
      const base = renumberNotes(sent, sent);
      const draft = mergeDraft(base, renumberNotes(sent, this.state.draft ?? sent), server);
      this.set({ result, base: server, draft, text, textBase: text, loadError: null });
      this.saved(text);
      return true;
    } catch (caught) {
      this.failed(caught);
      return false;
    }
  }

  private async saveText(): Promise<boolean> {
    const { text } = this.state;
    if (!text.trim()) {
      this.set({ save: "error", saveError: "The text is empty. The file keeps the last saved text." });
      return false;
    }
    this.set({ save: "saving", saveError: null });
    try {
      if (!this.tools.describe) {
        await writeFilmDescription(this.dir, text);
        this.set({ textBase: text });
        this.saved(text);
        return true;
      }
      const result = await this.describe(["--raw", "@payload"], text);
      const server = draftFromResult(result);
      const current = normalText(result.current);
      const untouched = this.state.text === text;
      this.set({ result, base: server, draft: server, textBase: untouched ? current : text, ...(untouched ? { text: current } : {}) });
      this.saved(current);
      return true;
    } catch (caught) {
      this.failed(caught);
      return false;
    }
  }

  private saved(text: string): void {
    const films = this.tools.describe ? this.state.result?.films : undefined;
    this.tools.onSaved?.([this.dir, ...(films ?? []).map((film) => film.dir).filter((dir) => dir && dir !== this.dir)], text);
    if (this.dirty()) {
      this.remember();
      this.set({ save: "pending" });
      this.schedule();
      return;
    }
    this.forget();
    this.set({ save: "saved", saveError: null });
  }

  private failed(caught: unknown): void {
    this.remember();
    this.set({ save: "error", saveError: errorText(caught, "Could not save the description.").replace(/^ERROR:\s*/, "") });
  }

  /* ------------------------------------------------------------ plots */

  /** Upload the charts to slow.pics. The only thing here that uploads: from its button and from Copy BBCode. */
  async uploadPlots(): Promise<void> {
    if (this.state.uploading) return;
    this.set({ uploading: true, uploadError: null, linksToAdd: [] });
    try {
      if (this.dirty() && !(await this.flush())) return;
      const result = await this.describe(["--upload-plots"]);
      this.take(result);
      const failed = (result as UploadAnswer).proof_upload_errors ?? [];
      const missing = (result.proof_links ?? result.proofs ?? []).filter((line) => !this.state.text.includes(line));
      this.set({ uploadError: failed.join(" ") || null, linksToAdd: this.state.mode === "text" ? missing : [] });
    } catch (caught) {
      this.set({ uploadError: errorText(caught, "Could not upload the plots.").replace(/^ERROR:\s*/, "") });
    } finally {
      this.set({ uploading: false });
    }
  }

  /* ------------------------------------------------------------ text <-> form */

  /** Edit descriere.txt itself. The form keeps its rows until the text changes. */
  async openText(): Promise<void> {
    if (this.dirty()) await this.flush();
    const { result } = this.state;
    const text = this.state.textBase || normalText(result?.text);
    this.set({ mode: "text", text, imported: null });
  }

  /** Back to the form. Only possible while the text is still the generated one. */
  openForm(): void {
    if (!this.state.result?.edited_by_hand && !this.dirty()) this.set({ mode: "form", imported: null });
  }

  /** Read the rows of the text. Writes nothing. */
  async readRows(series: string[] = []): Promise<void> {
    if (this.dirty() && !(await this.flush())) return;
    this.set({ importing: true, saveError: null });
    try {
      const imported = await this.describe([...(series.length ? ["--series", ...series] : []), "--import"]);
      this.set({ imported, importSeries: series });
    } catch (caught) {
      this.set({ save: "error", saveError: errorText(caught, "Could not read the text.") });
    } finally {
      this.set({ importing: false });
    }
  }

  cancelImport(): void {
    this.set({ imported: null, importSeries: [] });
  }

  /** Continue with the rows that were read, and write the text they give. */
  async acceptRows(): Promise<boolean> {
    const { imported, importSeries } = this.state;
    if (!imported) return false;
    const draft = draftFromResult(imported);
    this.set({ mode: "form", imported: null, importSeries: [], result: imported, base: draft, draft });
    return this.start(["--import", ...(importSeries.length ? ["--series", ...importSeries] : [])]);
  }

  /** Drop the text edited by hand and write the rows saved before it. */
  async useSavedRows(): Promise<boolean> {
    this.set({ mode: "form", imported: null });
    return this.start([]);
  }

  /** One text for several episodes, or this film alone again. */
  async setSeries(others: string[]): Promise<boolean> {
    if (this.saving) await this.saving;
    return this.start(others.length ? ["--series", ...others] : ["--no-series"]);
  }
}

const sessions = new Map<string, DescriptionSession>();

export function descriptionSession(dir: string): DescriptionSession {
  let session = sessions.get(dir);
  if (!session) {
    session = new DescriptionSession(dir);
    sessions.set(dir, session);
  }
  return session;
}

/** For tests: forget every open description. */
export function resetDescriptionSessions(): void {
  sessions.clear();
}
