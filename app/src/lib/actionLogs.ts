export interface TestLogEntry {
  path: string;
  title: string;
}

const STORAGE_KEY = "enkode.testLogs.v1";

export function loadTestLogs(): Record<string, TestLogEntry> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const result: Record<string, TestLogEntry> = {};
    for (const [filmId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (
        value &&
        typeof value === "object" &&
        typeof (value as TestLogEntry).path === "string" &&
        typeof (value as TestLogEntry).title === "string"
      ) {
        result[filmId] = {
          path: (value as TestLogEntry).path,
          title: (value as TestLogEntry).title,
        };
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function saveTestLogs(logs: Record<string, TestLogEntry>): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(logs));
  } catch {
    // Best-effort persistence; the in-memory map still works for this session.
  }
}
