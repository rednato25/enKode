import { useState } from "react";
import type { Film } from "../../data/types";
import { runFilmJson } from "../../lib/bridge";
import { errorText } from "../../lib/errors";
import type { BridgeSettings } from "../../lib/settings";
import { Button } from "../Button";
import { useToast } from "../Toast";

interface PickedFrames {
  frames: number[];
  files: number;
  left_out: string[];
}

const COUNT_KEY = "enkode.compareFrames";

/** Frames that are B-frames in every tab, for Add multiple frames in VSView, which would decode all files to find them. */
export function CopyFrames({ film, paths, disabled }: { film: Film; paths: Pick<BridgeSettings, "python" | "filmPy">; disabled?: string }) {
  const { pushToast } = useToast();
  const [count, setCount] = useState(() => localStorage.getItem(COUNT_KEY) ?? "15");
  const [working, setWorking] = useState(false);
  const wanted = /^\d{1,3}$/.test(count.trim()) ? Number(count) : 0;

  const copy = async () => {
    if (!film.path) return;
    setWorking(true);
    try {
      const found = await runFilmJson<PickedFrames>(paths.python, paths.filmPy, ["compare-frames", "--count", String(wanted), "--json", "--dir", film.path]);
      await navigator.clipboard.writeText(`[${found.frames.join(", ")}]`);
      localStorage.setItem(COUNT_KEY, String(wanted));
      pushToast(
        `${found.frames.length} frames copied, B-frames in ${found.files === 1 ? "the one file" : `all ${found.files} files`} checked. In VSView: the arrow next to Add current frame, Add multiple frames, Ctrl+V.${
          found.left_out.length ? ` Not checked: ${found.left_out.join("; ")}.` : ""
        }`,
      );
    } catch (caught) {
      pushToast(`No frames copied: ${errorText(caught).replace(/^ERROR:\s*/, "")}`);
    } finally {
      setWorking(false);
    }
  };

  return (
    <span className="cmpframes">
      <Button
        variant="ghost"
        disabled={Boolean(disabled) || working || !wanted}
        title={disabled ?? "Spread over the film and found at once. Clear the picture types in VSView, or it looks for them again."}
        onClick={() => void copy()}
      >
        {working ? "Picking…" : "Copy B-frames"}
      </Button>
      <input className="dinput" aria-label="How many frames" inputMode="numeric" value={count} onChange={(event) => setCount(event.target.value)} />
    </span>
  );
}
