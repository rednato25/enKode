/** A small BBCode parser for the tags of the description template. Unknown tags stay text. */

export type BbTag = "b" | "color" | "size" | "center" | "quote" | "url" | "list" | "item" | "spoiler" | "code";

export interface BbNode {
  tag: BbTag;
  arg: string;
  children: BbChild[];
}

export type BbChild = string | BbNode;

interface OpenNode extends BbNode {
  /** The tag as typed, shown when it is never closed. */
  source: string;
}

const TOKEN = /\[(\/?)(b|color|size|center|quote|url|list|spoiler|code)(?:=([^\]\n]*))?\]|\[\*\]/gi;

function trimList(children: BbChild[]): BbChild[] {
  // Line ends between items and before [/list] are layout of the source, not content.
  return children.filter((child) => typeof child !== "string" || child.trim() !== "");
}

function trimItem(children: BbChild[]): BbChild[] {
  const out = [...children];
  const last = out[out.length - 1];
  if (typeof last === "string") out[out.length - 1] = last.replace(/\s+$/, "");
  return out.filter((child) => child !== "");
}

export function parseBbcode(text: string): BbChild[] {
  const root: OpenNode = { tag: "quote", arg: "", children: [], source: "" };
  const stack: OpenNode[] = [root];
  const top = () => stack[stack.length - 1];
  const push = (value: string) => {
    if (!value) return;
    const { children } = top();
    const last = children.length - 1;
    if (typeof children[last] === "string") children[last] += value;
    else children.push(value);
  };
  const closeTop = (closed: boolean) => {
    const node = stack.pop()!;
    const parent = top();
    if (node.tag === "item") {
      parent.children.push({ tag: "item", arg: "", children: trimItem(node.children) });
    } else if (closed) {
      const children = node.tag === "list" ? trimList(node.children) : node.children;
      parent.children.push({ tag: node.tag, arg: node.arg, children });
    } else {
      push(node.source);
      for (const child of node.children) {
        if (typeof child === "string") push(child);
        else parent.children.push(child);
      }
    }
  };

  let at = 0;
  TOKEN.lastIndex = 0;
  for (let match = TOKEN.exec(text); match; match = TOKEN.exec(text)) {
    push(text.slice(at, match.index));
    at = match.index + match[0].length;
    if (match[0] === "[*]") {
      if (top().tag === "item") closeTop(true);
      stack.push({ tag: "item", arg: "", children: [], source: "" });
      continue;
    }
    const tag = match[2].toLowerCase() as BbTag;
    if (!match[1]) {
      if (tag === "code") {
        const end = text.toLowerCase().indexOf("[/code]", at);
        if (end < 0) push(match[0]);
        else {
          top().children.push({ tag, arg: "", children: [text.slice(at, end).replace(/^\n|\n$/g, "")] });
          at = end + "[/code]".length;
          TOKEN.lastIndex = at;
        }
        continue;
      }
      stack.push({ tag, arg: (match[3] ?? "").trim(), children: [], source: match[0] });
      continue;
    }
    const open = stack.map((node) => node.source !== "" && node.tag === tag).lastIndexOf(true);
    if (open < 0) {
      push(match[0]);
      continue;
    }
    while (stack.length - 1 > open) closeTop(false);
    closeTop(true);
  }
  push(text.slice(at));
  while (stack.length > 1) closeTop(false);
  return root.children;
}
