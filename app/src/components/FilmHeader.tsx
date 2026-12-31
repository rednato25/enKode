import { memo, useEffect, useState } from "react";
import type { Film } from "../data/types";
import { cx } from "../lib/cx";
import { encodedRate } from "../lib/filmSettings";
import type { FilmStage, NextStep } from "../lib/filmStage";
import { filmLabel } from "../lib/series";
import { formatKbps } from "../lib/units";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { RenameDialog } from "./RenameDialog";

interface FilmHeaderProps {
  film: Film;
  stage: FilmStage;
  /** Null when there is nothing to do, or its page is already open. */
  next: NextStep | null;
  onNext: () => void;
  onFolder: () => void;
  /** Undefined when the engine cannot rename. */
  onRename?: (name: string) => Promise<boolean>;
  renameDisabled?: boolean;
}

/** What the release name does not say: picture size, codec and the rate, of the finished video when there is one. */
function factsOf(film: Film): string {
  const { videoConfig: video } = film;
  const size = video?.width && video.height ? `${video.width}×${video.height}` : "";
  const { crf, bitrate } = encodedRate(film) ?? (film.encodeRc === "2pass"
    ? { crf: null, bitrate: film.encodeBitrate ?? 0 }
    : { crf: film.encodeCrf ?? null, bitrate: null });
  const rate = crf !== null ? `CRF ${crf}` : bitrate !== null ? formatKbps(bitrate) : "";
  return [size, film.codec, rate].filter(Boolean).join(", ");
}

function CopyRelease({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  return (
    <button
      type="button"
      className={cx("iconbtn", copied && "done")}
      aria-label={copied ? "Release name copied" : "Copy release name"}
      title={copied ? "Copied" : "Copy release name"}
      onClick={() => void copy()}
    >
      <Icon name={copied ? "check" : "copy"} size={13} />
    </button>
  );
}

export const FilmHeader = memo(function FilmHeader({ film, stage, next, onNext, onFolder, onRename, renameDisabled }: FilmHeaderProps) {
  const [renaming, setRenaming] = useState(false);
  // The number runs in the sidebar and on Encode; here it would only be a third one.
  const status = (stage.label || "Finished").replace(/,?\s*\d+(?:\.\d+)?%$/, "");
  const release = film.release ?? film.id;
  return (
    <header className="filmhead">
      <div className="headline">
        <h1 title={film.title}>{filmLabel(film)}</h1>
        {film.year ? <span className="year">{film.year}</span> : null}
        {status === next?.label ? null : <span className={cx("headstatus", stage.tone)}>{status}</span>}
        <span className="headspace" />
        {next ? (
          <Button variant={next.quiet ? "default" : "primary"} onClick={onNext}>
            {next.label}
          </Button>
        ) : null}
        <button type="button" className="iconbtn folder" aria-label="Open folder" title="Open folder" onClick={onFolder}>
          <Icon name="folder" size={16} />
        </button>
      </div>
      <div className="releaseline">
        <span className="releasename" title={release}>
          {release}
        </span>
        <CopyRelease text={release} />
        {onRename && !film.movedFinal ? (
          <button
            type="button"
            className="iconbtn"
            aria-label="Rename release"
            title={renameDisabled ? "Wait for this film's running job to finish" : "Rename release"}
            disabled={renameDisabled}
            onClick={() => setRenaming(true)}
          >
            <Icon name="edit" size={13} />
          </button>
        ) : null}
        <span className="releasefacts">{factsOf(film)}</span>
      </div>
      {renaming && onRename ? <RenameDialog film={film} onRename={onRename} onClose={() => setRenaming(false)} /> : null}
    </header>
  );
});
