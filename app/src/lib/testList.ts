/** The CRF list last used for tests of new or several films. */
const KEY = "enkode.testList.v1";

export function loadTestList(autoSupported: boolean): string {
  const saved = window.localStorage.getItem(KEY)?.trim();
  if (saved && saved !== "auto") return saved.replace(/,/g, ", ");
  return autoSupported ? "auto" : "17, 18, 19";
}

export function saveTestList(crfs: string): void {
  window.localStorage.setItem(KEY, crfs);
}
