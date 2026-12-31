import { useId, useState, type ReactNode } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { sourceGroup } from "../../lib/description";
import {
  formatExtraLine,
  looksLikePath,
  NO_PLACE,
  parseExtraLine,
  parseExtraLines,
  placeText,
  type CompareFile,
  type Place,
  type SyncPoint,
} from "../../lib/compareUpdate";
import { Button } from "../Button";
import { Icon } from "../Icon";

interface CompareFilesProps {
  /** One `path|Name @frame=seen|+N` per line, the form film.py takes. */
  text: string;
  onChange: (text: string) => void;
  /** The button that aligns all of them. */
  align?: ReactNode;
  /** By path: why a file could not be aligned, or what to know about it. */
  problems?: Readonly<Record<string, string>>;
  disabled?: boolean;
}

const fileName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** Releases to compare with: name, frame offset and sync points per file. */
export function CompareFiles({ text, onChange, align, problems = {}, disabled = false }: CompareFilesProps) {
  const [notAPath, setNotAPath] = useState(false);
  const [asText, setAsText] = useState(false);
  const [path, setPath] = useState("");
  const files = parseExtraLines(text).map(parseExtraLine);
  const write = (next: CompareFile[]) => onChange(next.map(formatExtraLine).join("\n"));
  const change = (index: number, patch: Partial<CompareFile>) =>
    write(files.map((file, at) => (at === index ? { ...file, ...patch } : file)));
  const add = (lines: string[]) => {
    const added = lines.map(parseExtraLine).filter((file) => file.path);
    if (!added.length) return;
    write([...files, ...added.map((file) => ({ ...file, label: file.label || sourceGroup(file.path) }))]);
  };
  const browse = async () => {
    const picked = await open({
      multiple: true,
      title: "Releases to compare with",
      filters: [{ name: "Video", extensions: ["mkv", "mp4", "m2ts", "ts", "avi"] }],
    }).catch(() => null);
    if (picked) add(Array.isArray(picked) ? picked : [picked]);
  };

  return (
    <fieldset className="cmpfiles" disabled={disabled} aria-label="Other releases">
      <div className="cmphead">
        <h3>Other releases</h3>
        {align}
        <button type="button" className="linkbtn cmpastext" aria-pressed={asText} onClick={() => setAsText(!asText)}>
          {asText ? "Edit as rows" : "Edit as text"}
        </button>
      </div>
      {asText ? (
        <textarea
          className="dinput cmptext"
          aria-label="Extra files (path|Name|+N)"
          value={text}
          placeholder={"F:\\Downloads\\AltRelease\\film.mkv|AltGroup|+12"}
          spellCheck={false}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <>
          {files.map((file, index) => (
            <CompareRow
              key={`${index}-${file.path}`}
              file={file}
              problem={problems[file.path]}
              onChange={(patch) => change(index, patch)}
              onRemove={() => write(files.filter((_file, at) => at !== index))}
            />
          ))}
          <div className="cmpadd">
            <input
              className="dinput"
              value={path}
              aria-label="Path of a release to add"
              placeholder="Paste the path of a release and press Enter"
              spellCheck={false}
              aria-invalid={notAPath}
              onChange={(event) => {
                setPath(event.target.value);
                setNotAPath(false);
              }}
              onPaste={(event) => {
                const lines = parseExtraLines(event.clipboardData.getData("text"));
                if (!lines.length || !lines.every(looksLikePath)) return;
                event.preventDefault();
                add(lines);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || !path.trim()) return;
                if (!looksLikePath(path)) {
                  setNotAPath(true);
                  return;
                }
                add([path]);
                setPath("");
              }}
            />
            <Button size="sm" onClick={() => void browse()}>
              Choose files…
            </Button>
          </div>
          {notAPath ? (
            <p className="form-error" role="alert">
              This is not the path of a file. Paste the whole path, for example F:\\Torrents\\Film.mkv, or choose it.
            </p>
          ) : null}
        </>
      )}
    </fieldset>
  );
}

interface CompareRowProps {
  file: CompareFile;
  problem?: string;
  onChange: (patch: Partial<CompareFile>) => void;
  onRemove: () => void;
}

function CompareRow({ file, problem, onChange, onRemove }: CompareRowProps) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const name = file.label || fileName(file.path);
  const count = file.points.length;
  const moved = placeText(file.place);
  return (
    <div className="cmpitem">
      <div className="cmprow">
        <span className="cmppath mono" title={file.path}>
          {fileName(file.path)}
        </span>
        <LabelInput value={file.label} label={`Name for ${fileName(file.path)}`} onChange={(label) => onChange({ label })} />
        <span className="cmpoffset" role="group" aria-label={`Offset of ${name} in frames`}>
          <button type="button" className="diconbtn" aria-label={`${name}: one frame less`} onClick={() => onChange({ offset: file.offset - 1 })}>
            <Icon name="minus" size={12} />
          </button>
          <OffsetInput value={file.offset} label={`Offset of ${name}`} onChange={(offset) => onChange({ offset })} />
          <button type="button" className="diconbtn" aria-label={`${name}: one frame more`} onClick={() => onChange({ offset: file.offset + 1 })}>
            <Icon name="plus" size={12} />
          </button>
        </span>
        <button
          type="button"
          className="cmpsync"
          aria-expanded={open}
          aria-controls={panel}
          aria-label={`Position and sync points of ${name}${moved ? `, ${moved}` : ""}${count ? `, ${count} sync points` : ""}`}
          title="Move the picture by pixels, or set sync points for a release that loses sync later in the film"
          onClick={() => setOpen(!open)}
        >
          <Icon name="chevron" size={11} />
          Adjust{count || moved ? <i className="cmpdot" /> : null}
        </button>
        <button type="button" className="diconbtn" aria-label={`Remove ${name}`} title="Remove from the comparison" onClick={onRemove}>
          <Icon name="close" size={10} />
        </button>
      </div>
      {problem ? (
        <p className="cmpproblem" role="status">
          {problem}.
        </p>
      ) : null}
      {moved && !open ? <p className="cmpmoved">{moved}</p> : null}
      {open ? (
        <div id={panel}>
          <PlaceControls name={name} place={file.place} onChange={(place) => onChange({ place })} />
          <SyncPoints name={name} points={file.points} onChange={(points) => onChange({ points })} />
        </div>
      ) : null}
    </div>
  );
}

const PLACE_FIELDS = [
  { label: "Right", hint: "Pixels to the right; negative moves it left" },
  { label: "Down", hint: "Pixels down; negative moves it up" },
  { label: "Wider", hint: "Pixels the picture gets wider; negative makes it narrower" },
  { label: "Higher", hint: "Pixels the picture gets higher; negative makes it lower" },
];

/** Moves the picture of one file. The part that all files have in common is what every tab shows. */
function PlaceControls({ name, place, onChange }: { name: string; place: Place; onChange: (place: Place) => void }) {
  const set = (index: number, value: number) => onChange(place.map((old, at) => (at === index ? value : old)) as Place);
  return (
    <div className="cmpplace" role="group" aria-label={`Position of ${name}`}>
      {PLACE_FIELDS.map(({ label, hint }, index) => (
        <div className="cmpplacefield" key={label}>
          <span>{label}</span>
          <span className="cmpoffset">
            <button type="button" className="diconbtn" aria-label={`${name}: ${label} one pixel less`} onClick={() => set(index, place[index] - 1)}>
              <Icon name="minus" size={12} />
            </button>
            <OffsetInput value={place[index]} label={`${label} of ${name}`} title={hint} onChange={(value) => set(index, value)} />
            <button type="button" className="diconbtn" aria-label={`${name}: ${label} one pixel more`} onClick={() => set(index, place[index] + 1)}>
              <Icon name="plus" size={12} />
            </button>
          </span>
        </div>
      ))}
      {place.some(Boolean) ? (
        <button type="button" className="linkbtn" onClick={() => onChange(NO_PLACE)}>
          Reset
        </button>
      ) : null}
    </div>
  );
}

interface PointDraft {
  frame: string;
  seen: string;
  exact?: true;
}

const EMPTY_POINT: PointDraft = { frame: "", seen: "" };
const pointDrafts = (points: SyncPoint[]): PointDraft[] =>
  points.length ? points.map(({ frame, seen, exact }) => ({ frame: String(frame), seen: String(seen), ...(exact ? { exact } : {}) })) : [EMPTY_POINT];
/** The rows with both frames filled in; a half typed one is not used yet. */
const finishedPoints = (drafts: PointDraft[]): SyncPoint[] =>
  drafts.filter(({ frame, seen }) => frame && seen).map(({ frame, seen, exact }) => ({ frame: Number(frame), seen: Number(seen), ...(exact ? { exact } : {}) }));

function SyncPoints({ name, points, onChange }: { name: string; points: SyncPoint[]; onChange: (points: SyncPoint[]) => void }) {
  const [drafts, setDrafts] = useState(() => pointDrafts(points));
  // Changed from outside, as with "Use" in the history.
  if (JSON.stringify(finishedPoints(drafts)) !== JSON.stringify(points)) setDrafts(pointDrafts(points));
  const update = (next: PointDraft[]) => {
    setDrafts(next.length ? next : [EMPTY_POINT]);
    onChange(finishedPoints(next));
  };
  const type = (index: number, patch: Partial<PointDraft>) =>
    update(drafts.map((draft, at) => (at === index ? { frame: draft.frame, seen: draft.seen, ...patch } : draft)));
  const digits = (text: string) => text.replace(/\D/g, "").slice(0, 7);
  const last = drafts[drafts.length - 1];
  return (
    <div className="cmppoints" role="group" aria-label={`Sync points of ${name}`}>
      <p className="dhint">
        Find the same picture in both VSView tabs and type the two frame numbers. It stays in sync from there until the next point.
      </p>
      {drafts.map((draft, index) => (
        <div className="cmppoint" key={index}>
          <label>
            Frame in Source
            <input className="dinput mono" inputMode="numeric" value={draft.frame} onChange={(event) => type(index, { frame: digits(event.target.value) })} />
          </label>
          <label>
            Same picture in {name}
            <input className="dinput mono" inputMode="numeric" value={draft.seen} onChange={(event) => type(index, { seen: digits(event.target.value) })} />
          </label>
          <button
            type="button"
            className="diconbtn"
            aria-label={`Remove sync point ${index + 1} of ${name}`}
            title="Remove this point"
            disabled={drafts.length === 1 && !draft.frame && !draft.seen}
            onClick={() => update(drafts.filter((_draft, at) => at !== index))}
          >
            <Icon name="close" size={10} />
          </button>
        </div>
      ))}
      <div className="cmppointadd">
        <button type="button" className="linkbtn" disabled={!last.frame || !last.seen} onClick={() => setDrafts([...drafts, EMPTY_POINT])}>
          Add point
        </button>
        <span className="dhint">Press Ctrl+R in VSView before you look for the next one.</span>
      </div>
    </div>
  );
}

/** Shows what is typed: the line it is written to does not keep the space before the next word. */
function LabelInput({ value, label, onChange }: { value: string; label: string; onChange: (value: string) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <input
      className="dinput"
      value={typed !== null && typed.trim() === value ? typed : value}
      aria-label={label}
      placeholder="Name on image"
      spellCheck={false}
      onChange={(event) => {
        const name = event.target.value.replace(/\|/g, "");
        setTyped(name);
        onChange(name);
      }}
      onBlur={() => setTyped(null)}
    />
  );
}

const FRAMES_HINT = "Frames: + skips the first frames of this file, - adds frames before it";

function OffsetInput({ value, label, title = FRAMES_HINT, onChange }: { value: number; label: string; title?: string; onChange: (value: number) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const shown = value > 0 ? `+${value}` : String(value);
  return (
    <input
      className="dinput mono"
      value={typed ?? shown}
      aria-label={label}
      title={title}
      inputMode="numeric"
      onFocus={(event) => event.target.select()}
      onChange={(event) => {
        setTyped(event.target.value);
        const number = Number(event.target.value.trim() || "0");
        // Frames are whole; a picture that is resized can lie between two pixels.
        if (title === FRAMES_HINT ? Number.isSafeInteger(number) : Number.isFinite(number)) onChange(number);
      }}
      onKeyDown={(event) => {
        if (event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
        event.preventDefault();
        setTyped(null);
        onChange(value + (event.key === "ArrowUp" ? 1 : -1));
      }}
      onBlur={() => setTyped(null)}
    />
  );
}
