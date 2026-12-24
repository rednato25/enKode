/** Stand-ins for the @tauri-apps modules the interface imports directly. */
export const listen = async () => () => {};
export const getVersion = async () => "0.9.6";
export const getCurrentWebviewWindow = () => ({ onDragDropEvent: async () => () => {} });
export const open = async () => [
  "F:\\remux\\Sherlock Holmes (1954)\\Season 1\\S01E04.mkv",
  "F:\\remux\\Sherlock Holmes (1954)\\Season 1\\S01E05.mkv",
];
export const openUrl = async () => {};
