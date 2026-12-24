import type { DescribeResult } from "../../lib/description";
import type { DescriptionSession } from "../../lib/descriptionSession";
import { Button } from "../Button";

const count = (value: number, one: string, many = `${one}s`) => `${value} ${value === 1 ? one : many}`;

/** What reading a hand-edited text into rows keeps, changes and leaves out. */
export function ImportReview({ result, session }: { result: DescribeResult; session: DescriptionSession }) {
  const report = result.import;
  const { unparsed = [], placeholders = [], refreshed = [], differences = [], counts } = report ?? {};
  const episodes = result.model.series ? result.films.length : 0;
  return (
    <div className="dimport" role="region" aria-label="Text read into the form">
      <h3>{episodes ? `One form for ${episodes} episodes` : "The text as a form"}</h3>
      <p>
        {counts
          ? `Read ${count(counts.sources, "source")}, ${count(counts.comps, "comparison")} and ${count(counts.notes, "note")}. `
          : ""}
        The preview shows the result. Nothing is written yet.
      </p>
      {unparsed.length ? (
        <section>
          <h4 className="is-warn">Not kept: {count(unparsed.length, "line")} the form has no place for</h4>
          <ul>
            {unparsed.map((item) => (
              <li key={item.line}>
                <span>line {item.line}</span> <code>{item.text}</code>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {placeholders.length ? (
        <section>
          <h4>Placeholders left out</h4>
          <ul>
            {placeholders.map((item) => (
              <li key={`${item.line}-${item.text}`}>
                <span>line {item.line}</span> <code>{item.text.replace(/\[\/?[^\]\n]*\]/g, "")}</code>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {refreshed.length ? (
        <section>
          <h4>Numbers that follow the encode now</h4>
          <ul>
            {refreshed.map((item) => (
              <li key={item.new}>
                <code>{item.new}</code>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {differences.length ? (
        <details open={differences.length <= 8}>
          <summary>{count(differences.length, "changed line")}</summary>
          <pre className="ddiff">
            {differences.map((line, index) => (
              <span key={index} data-sign={line[0]}>
                {line[0]} {line.slice(1).replace(/\[\/?(?:b|color|size|url|quote)(?:=#?\w*)?\]/g, "")}
                {"\n"}
              </span>
            ))}
          </pre>
        </details>
      ) : (
        <p>The text stays the same, line by line.</p>
      )}
      <div className="dimportactions">
        <Button variant="primary" onClick={() => void session.acceptRows()}>
          Use the form
        </Button>
        <Button variant="ghost" onClick={() => session.cancelImport()}>
          Keep the text
        </Button>
        <span className="dhint">The old text stays in descriere.prev.txt.</span>
      </div>
    </div>
  );
}
