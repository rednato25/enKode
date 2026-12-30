import { useId } from "react";
import type { Film } from "../data/types";
import { joinPath } from "../lib/platform";
import { finalContents } from "../lib/preflight";
import { Button } from "./Button";
import { FinalContents } from "./FinalContents";
import { Icon } from "./Icon";
import { Modal } from "./Modal";

interface MuxReceiptDialogProps {
  mode: "mux" | "encode";
  film: Film;
  onClose: () => void;
}

export function MuxReceiptDialog({ mode, film, onClose }: MuxReceiptDialogProps) {
  const titleId = useId();
  const file = film.path && film.finalName ? joinPath(film.path, film.finalName) : (film.finalName ?? "");
  return (
    <Modal labelledBy={titleId} onClose={onClose} className="preflight">
      <div className="mhead">
        <h2 id={titleId}>{mode === "mux" ? "Mux complete" : "Encode and mux complete"}</h2>
        <button className="x" type="button" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={15} strokeWidth={2} />
        </button>
      </div>
      <div className="mbody">
        <p className="preflightwhat">The final MKV is written and passed the checks.</p>
        <FinalContents rows={[{ label: "File", value: file }, ...finalContents(film, mode === "mux")]} />
        <div className="mfoot">
          <div className="spacer" />
          <Button variant="primary" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </Modal>
  );
}
