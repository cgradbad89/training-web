export type SyncStatus = {
  state: string;
  workoutId?: string;
  fence?: number;
  choicesExpireAt?: number;
  choices?: { choiceRef: string; startUtc: string }[];
};

// Invoked only by a click. A timeout, stream renewal or remount must never
// synthesize a choice, a new intent or a second submission.
export async function syncNow(
  send: (path: string, body: object) => Promise<SyncStatus & { selectionRef?: string }>,
  choice?: string,
) {
  if (!choice) {
    const found = await send("discover", { intent: crypto.randomUUID() });
    if (found.state !== "choose" || found.choices?.length !== 1) return found;
    choice = found.choices[0].choiceRef;
  }
  if (!choice) throw Error("Missing choice");
  const selected = await send("select", { choiceRef: choice });
  if (!selected.selectionRef) throw Error("Selection unavailable");
  return send("", { selectionRef: selected.selectionRef });
}
