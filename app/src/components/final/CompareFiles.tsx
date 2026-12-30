import { useId, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { sourceGroup } from "../../lib/description";
import { formatExtraLine, parseExtraLine, parseExtraLines, type CompareFile, type SyncPoint } from "../../lib/compareUpdate";
import { Button } from "../Button";
import { Icon } from "../Icon";

interface CompareFilesProps {
  /** One `path|Name @frame=seen|+N` per line, the form film.py takes. */
  text: string;
  onChange: (text: string) => void;
}

const fileName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** Releases to compare with: name, frame offset and sync points per file. */
export function CompareFiles({ text, onChange }: CompareFilesProps) {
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
    <div className="cmpfiles">
      <div className="cmphead">
        <h3>Extra files</h3>
        <button type="button" className="linkbtn" aria-pressed={asText} onClick={() => setAsText(!asText)}>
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
              onChange={(event) => setPath(event.target.value)}
              onPaste={(event) => {
                const lines = parseExtraLines(event.clipboardData.getData("text"));
                if (!lines.length || !lines.every((line) => /[\\/]/.test(line))) return;
                event.preventDefault();
                add(lines);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || !path.trim()) return;
                add([path]);
                setPath("");
              }}
            />
            <Button size="sm" onClick={() => void browse()}>
              Choose files…
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

interface CompareRowProps {
  file: CompareFile;
  onChange: (patch: Partial<CompareFile>) => void;
  onRemove: () => void;
}

function CompareRow({ file, onChange, onRemove }: CompareRowProps) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const name = file.label || fileName(file.path);
  const count = file.points.length;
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
          aria-label={`Sync points of ${name}${count ? `, ${count} set` : ""}`}
          title="For a release that loses sync later in the film"
          onClick={() => setOpen(!open)}
        >
          <Icon name="chevron" size={11} />
          Sync{count ? <span className="cmpsynccount">{count}</span> : null}
        </button>
        <button type="button" className="diconbtn" aria-label={`Remove ${name}`} title="Remove from the comparison" onClick={onRemove}>
          <Icon name="close" size={10} />
        </button>
      </div>
      {open ? <SyncPoints id={panel} name={name} points={file.points} onChange={(points) => onChange({ points })} /> : null}
    </div>
  );
}

interface PointDraft {
  frame: string;
  seen: string;
}

const EMPTY_POINT: PointDraft = { frame: "", seen: "" };
const pointDrafts = (points: SyncPoint[]): PointDraft[] =>
  points.length ? points.map(({ frame, seen }) => ({ frame: String(frame), seen: String(seen) })) : [EMPTY_POINT];
/** The rows with both frames filled in; a half typed one is not used yet. */
const finishedPoints = (drafts: PointDraft[]): SyncPoint[] =>
  drafts.filter(({ frame, seen }) => frame && seen).map(({ frame, seen }) => ({ frame: Number(frame), seen: Number(seen) }));

function SyncPoints({ id, name, points, onChange }: { id: string; name: string; points: SyncPoint[]; onChange: (points: SyncPoint[]) => void }) {
  const [drafts, setDrafts] = useState(() => pointDrafts(points));
  // Changed from outside, as with "Use" in the history.
  if (JSON.stringify(finishedPoints(drafts)) !== JSON.stringify(points)) setDrafts(pointDrafts(points));
  const update = (next: PointDraft[]) => {
    setDrafts(next.length ? next : [EMPTY_POINT]);
    onChange(finishedPoints(next));
  };
  const type = (index: number, patch: Partial<PointDraft>) =>
    update(drafts.map((draft, at) => (at === index ? { ...draft, ...patch } : draft)));
  const digits = (text: string) => text.replace(/\D/g, "").slice(0, 7);
  const last = drafts[drafts.length - 1];
  return (
    <div className="cmppoints" id={id} role="group" aria-label={`Sync points of ${name}`}>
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

function OffsetInput({ value, label, onChange }: { value: number; label: string; onChange: (value: number) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const shown = value > 0 ? `+${value}` : String(value);
  return (
    <input
      className="dinput mono"
      value={typed ?? shown}
      aria-label={label}
      title="Frames: + skips the first frames of this file, - adds frames before it"
      inputMode="numeric"
      onFocus={(event) => event.target.select()}
      onChange={(event) => {
        setTyped(event.target.value);
        const number = Number(event.target.value.trim() || "0");
        if (Number.isSafeInteger(number)) onChange(number);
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
