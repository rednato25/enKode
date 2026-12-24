import { useEffect, useState } from "react";
import { probeTools } from "../../lib/bridge";
import { PATH_FIELDS, pathProblem, type PathKey } from "../../lib/pathCheck";
import type { BridgeSettings } from "../../lib/settings";

/** What is wrong with each path, checked on disk shortly after the last key. Nothing is run. */
export function usePathCheck(settings: BridgeSettings): Partial<Record<PathKey, string>> {
  const [problems, setProblems] = useState<Partial<Record<PathKey, string>>>({});
  const values = PATH_FIELDS.map(({ key }) => settings[key].trim());
  const signature = values.join("\n");

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void probeTools(PATH_FIELDS.map(({ key }, index) => ({ id: key, path: values[index] })))
        .catch(() => null)
        .then((found) => {
          if (cancelled || !found) return;
          const next: Partial<Record<PathKey, string>> = {};
          PATH_FIELDS.forEach((field, index) => {
            const problem = pathProblem(field, values[index], found.find((item) => item.id === field.key));
            if (problem) next[field.key] = problem;
          });
          setProblems(next);
        });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [signature]);
  return problems;
}
