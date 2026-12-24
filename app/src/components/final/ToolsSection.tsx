import { useEffect, useState } from "react";
import type { Film } from "../../data/types";
import { IS_DESKTOP, readImageData } from "../../lib/bridge";
import { errorText } from "../../lib/errors";
import { joinPath } from "../../lib/platform";
import type { FinalActionKey, FinalRunOptions } from "../../screens/FinalScreen";
import { Button } from "../Button";
import { Field } from "../Field";

interface ToolsSectionProps {
  film: Film;
  busy: boolean;
  blockedReason?: string;
  /** The engine builds the description here only when it has no form for it. */
  buildDescription: boolean;
  onRun: (action: FinalActionKey, options?: FinalRunOptions) => void;
}

/** What is needed now and then. The command name is in the tooltip. */
export function ToolsSection({ film, busy, blockedReason, buildDescription, onRun }: ToolsSectionProps) {
  const [cllOpen, setCllOpen] = useState(false);
  const encoded = Boolean(film.hasFinal || film.encode);
  const wait = busy ? "Wait for this film's running job to finish." : blockedReason;
  const tools = [
    { key: "check" as const, label: "Check release", command: "film check: name, crop, disk space, subtitles and tags", off: "" },
    {
      key: "teste" as const,
      label: "Rebuild test table",
      command: "film teste: the table again from the test logs",
      off: film.hasTests ? "" : "This film has no tests.",
    },
    ...(buildDescription
      ? [{ key: "descriere" as const, label: "Build description", command: "film descriere", off: encoded ? "" : "Encode the film first." }]
      : []),
    {
      key: "plot" as const,
      label: "Build charts",
      command: `film plot: bitrate of source and encode${film.hasHdr ? ", Dolby Vision, HDR10+" : ""}. Reads both files once.`,
      off: encoded ? "" : "Encode the film first.",
    },
  ];
  return (
    <>
      <div className="toolrow">
        {tools.map(({ key, label, command, off }) => (
          <Button key={key} size="sm" disabled={Boolean(off || wait)} title={off || wait || command} onClick={() => onRun(key)}>
            {label}
          </Button>
        ))}
        {film.hasHdr ? (
          <Button
            size="sm"
            aria-expanded={cllOpen}
            title="film cll: MaxCLL and MaxFALL"
            onClick={() => setCllOpen(!cllOpen)}
          >
            Measure MaxCLL…
          </Button>
        ) : null}
      </div>
      {cllOpen ? <CllForm film={film} reason={wait} onRun={onRun} /> : null}
      {film.plotFiles?.length ? <Plots film={film} files={film.plotFiles} /> : null}
    </>
  );
}

function CllForm({ film, reason, onRun }: { film: Film; reason?: string; onRun: ToolsSectionProps["onRun"] }) {
  const [file, setFile] = useState(film.finalName && film.path && film.hasFinal ? joinPath(film.path, film.finalName) : "");
  const [save, setSave] = useState(false);
  return (
    <div className="cllform">
      <Field label="MKV to measure" htmlFor="final-cll-file">
        <input id="final-cll-file" className="inp" value={file} placeholder="Path of an MKV" spellCheck={false} onChange={(event) => setFile(event.target.value)} />
      </Field>
      <label className="check">
        <input type="checkbox" checked={save} onChange={(event) => setSave(event.target.checked)} />
        Save the result to film.json and the Dolby Vision RPU
      </label>
      <Button size="sm" disabled={!file.trim() || Boolean(reason)} title={reason} onClick={() => onRun("cll", { cllFile: file, cllSet: save })}>
        Measure
      </Button>
    </div>
  );
}

function Plots({ film, files }: { film: Film; files: string[] }) {
  const [images, setImages] = useState<Record<string, { data?: string; error?: string }>>({});
  const key = files.join("|");
  useEffect(() => {
    if (!IS_DESKTOP || !film.path) return;
    let cancelled = false;
    for (const file of key.split("|")) {
      readImageData(joinPath(film.path, file)).then(
        (data) => !cancelled && setImages((current) => ({ ...current, [file]: { data } })),
        (caught: unknown) =>
          !cancelled && setImages((current) => ({ ...current, [file]: { error: errorText(caught, "Could not read the image.") } })),
      );
    }
    return () => {
      cancelled = true;
    };
  }, [film.path, key]);
  return (
    <div className="plotgrid">
      {files.map((file) => (
        <figure className="plotitem" key={file}>
          {images[file]?.data ? (
            <img src={images[file].data} alt={`Chart ${file}`} loading="lazy" />
          ) : (
            <div className="plotplaceholder">{images[file]?.error ?? "Loading…"}</div>
          )}
          <figcaption>{file}</figcaption>
        </figure>
      ))}
    </div>
  );
}
