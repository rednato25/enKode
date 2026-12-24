import type { EncodeLogLine } from "../data/types";

interface LogTailProps {
  lines: EncodeLogLine[];
}

export function LogTail({ lines }: LogTailProps) {
  return (
    <div className="logbox" role="log" aria-label="Last log lines">
      {lines.map((line, index) => {
        if (line.tone === "info") {
          const separator = line.text.indexOf(": ");
          const prefix = separator >= 0 ? line.text.slice(0, separator) : line.text;
          const rest = separator >= 0 ? line.text.slice(separator) : "";
          return (
            <div className="log-line" key={`${index}-${line.text}`}>
              <span className="acc">{prefix}</span>
              {rest}
            </div>
          );
        }

        return (
          <div
            className={`log-line${line.tone === "hi" ? " hi" : ""}${line.tone === "dim" ? " dim2" : ""}`}
            key={`${index}-${line.text}`}
          >
            {line.text}
          </div>
        );
      })}
    </div>
  );
}
