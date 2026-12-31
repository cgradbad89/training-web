import { runningVo2Source, type RunningVo2History } from "../runningVo2";

/** Sparse invented observations, including one beyond the fixture's report. */
export function runningHistory(uid: string): RunningVo2History {
  return { uid, events: [9, 12, 14].map((n, index) => {
    const timestamp = +new Date(2028, 2, n, 9);
    return {
      ...runningVo2Source, status: "measured", value: [44, 46.72, 57][index],
      precision: index === 1 ? "precise" : "rounded", sourceDate: "2028-03-" + String(n).padStart(2, "0"),
      observedAt: timestamp, checkedAt: timestamp, availableAt: timestamp + 1,
      observationRevision: 1, revision: 1, sourceStale: false,
    };
  }) };
}
