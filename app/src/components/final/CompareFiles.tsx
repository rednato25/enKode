import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { sourceGroup } from "../../lib/description";
import { formatExtraLine, parseExtraLine, parseExtraLines, type CompareFile } from "../../lib/compareUpdate";
import { Button } from "../Button";
import { Icon } from "../Icon";

interface CompareFilesProps {
  /** One `path|Name|+N` per line, the form film.py takes. */
  text: string;
  onChange: (text: string) => void;
}

const fileName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** Releases to compare with: name and frame offset per file. */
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
          {files.map((file, index) => {
            const name = file.label || fileName(file.path);
            return (
              <div className="cmprow" key={index}>
                <span className="cmppath mono" title={file.path}>
                  {fileName(file.path)}
                </span>
                <input
                  className="dinput"
                  value={file.label}
                  aria-label={`Name for ${fileName(file.path)}`}
                  placeholder="Name on image"
                  spellCheck={false}
                  onChange={(event) => change(index, { label: event.target.value.replace(/\|/g, "") })}
                />
                <span className="cmpoffset" role="group" aria-label={`Offset of ${name} in frames`}>
                  <button type="button" className="diconbtn" aria-label={`${name}: one frame less`} onClick={() => change(index, { offset: file.offset - 1 })}>
                    <Icon name="minus" size={12} />
                  </button>
                  <OffsetInput value={file.offset} label={`Offset of ${name}`} onChange={(offset) => change(index, { offset })} />
                  <button type="button" className="diconbtn" aria-label={`${name}: one frame more`} onClick={() => change(index, { offset: file.offset + 1 })}>
                    <Icon name="plus" size={12} />
                  </button>
                </span>
                <button type="button" className="diconbtn" aria-label={`Remove ${name}`} title="Remove from the comparison" onClick={() => write(files.filter((_file, at) => at !== index))}>
                  <Icon name="close" size={10} />
                </button>
              </div>
            );
          })}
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
