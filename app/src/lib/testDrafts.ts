/** What was typed on Tests but not started yet, so that another tab or film does not lose it. */
export interface TestDraft {
  /** The CRFs to test. */
  list?: string;
  /** Settings to compare. */
  variants?: string[];
}

const drafts = new Map<string, TestDraft>();

export const testDraft = (filmId: string): TestDraft => drafts.get(filmId) ?? {};

export function keepTestDraft(filmId: string, patch: TestDraft): void {
  drafts.set(filmId, { ...testDraft(filmId), ...patch });
}

export const resetTestDrafts = () => drafts.clear();
