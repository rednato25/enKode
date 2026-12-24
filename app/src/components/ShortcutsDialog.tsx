import { useId } from "react";
import { Icon } from "./Icon";
import { Modal } from "./Modal";

const GROUPS: { title: string; keys: [string, string][] }[] = [
  {
    title: "Films",
    keys: [
      ["Ctrl+K", "Search films; Enter opens the first match"],
      ["Alt+Up, Alt+Down", "Previous or next film"],
      ["Ctrl+click, Shift+click", "Select several films"],
      ["Ctrl+N", "Create film"],
    ],
  },
  {
    title: "Pages",
    keys: [
      ["Ctrl+1 to Ctrl+8", "Open a tab of the film"],
      ["Ctrl+B", "Batch"],
      ["Ctrl+Shift+Q", "Queue"],
      ["Ctrl+,", "Settings"],
      ["Ctrl+Shift+P", "Commands"],
      ["Ctrl+S", "Save the open form"],
      ["?", "This list"],
    ],
  },
  {
    title: "Queue",
    keys: [["Alt+Up, Alt+Down", "Move the focused job"]],
  },
];

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const titleId = useId();
  return (
    <Modal labelledBy={titleId} onClose={onClose} className="shortcuts-modal">
      <div className="mhead">
        <h2 id={titleId}>Keyboard shortcuts</h2>
        <button className="x" type="button" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={15} strokeWidth={2} />
        </button>
      </div>
      <div className="mbody">
        {GROUPS.map((group) => (
          <section key={group.title}>
            <h3>{group.title}</h3>
            <dl>
              {group.keys.map(([keys, action]) => (
                <div key={keys}>
                  <dt>
                    <kbd>{keys}</kbd>
                  </dt>
                  <dd>{action}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  );
}
