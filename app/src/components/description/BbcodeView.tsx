import { memo, useMemo, type ReactNode } from "react";
import { parseBbcode, type BbChild, type BbNode } from "../../lib/bbcode";
import { openExternal } from "../../lib/openExternal";

function lines(text: string, key: number): ReactNode[] {
  return text.split("\n").map((line, index) => (
    <span key={`${key}-${index}`}>
      {index ? <br /> : null}
      {line}
    </span>
  ));
}

const BLOCKS = new Set(["center", "quote", "list", "spoiler", "code", "item"]);
const isBlock = (node: BbChild | undefined) => typeof node === "object" && BLOCKS.has(node.tag);

function children(nodes: BbChild[]): ReactNode {
  const out: ReactNode[] = [];
  let items: ReactNode[] = [];
  const closeList = (key: number) => {
    if (items.length) out.push(<ul key={`list-${key}`}>{items}</ul>);
    items = [];
  };
  nodes.forEach((node, index) => {
    if (typeof node !== "string" && node.tag === "item") {
      items.push(<li key={index}>{children(node.children)}</li>);
      return;
    }
    closeList(index);
    if (typeof node !== "string") {
      out.push(<Tag key={index} node={node} />);
      return;
    }
    // A block ends its own line; the line end beside it adds nothing.
    let text = node;
    if (isBlock(nodes[index - 1])) text = text.replace(/^\n/, "");
    if (isBlock(nodes[index + 1])) text = text.replace(/\n$/, "");
    if (text) out.push(...lines(text, index));
  });
  closeList(nodes.length);
  return out;
}

function Tag({ node }: { node: BbNode }): ReactNode {
  const content = children(node.children);
  switch (node.tag) {
    case "b":
      return <strong>{content}</strong>;
    case "color":
      return <span style={/^(?:#[0-9a-f]{3,8}|[a-z]+)$/i.test(node.arg) ? { color: node.arg } : undefined}>{content}</span>;
    case "size": {
      const size = Number(node.arg);
      return <span style={size ? { fontSize: Math.min(28, Math.max(9, size)) } : undefined}>{content}</span>;
    }
    case "center":
      return <div className="bbcenter">{content}</div>;
    case "quote":
      return <blockquote>{content}</blockquote>;
    case "list":
      return <div className="bblist">{content}</div>;
    case "spoiler":
      return (
        <details>
          <summary>Spoiler</summary>
          {content}
        </details>
      );
    case "code":
      return <pre>{node.children.join("")}</pre>;
    case "url": {
      const url = node.arg || (typeof node.children[0] === "string" ? node.children[0].trim() : "");
      if (!/^https?:\/\//i.test(url)) return <span>{content}</span>;
      return (
        <a
          href={url}
          title={url}
          onClick={(event) => {
            event.preventDefault();
            void openExternal(url);
          }}
        >
          {content}
        </a>
      );
    }
    default:
      return content;
  }
}

/** The description as a tracker shows it. */
export const BbcodeView = memo(function BbcodeView({ text }: { text: string }) {
  const nodes = useMemo(() => parseBbcode(text.trim()), [text]);
  return <div className="bbview">{children(nodes)}</div>;
});
