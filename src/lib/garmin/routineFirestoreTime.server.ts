const nanosPerMillisecond = BigInt(1_000_000);

export function millisecondInstant(ms: number) {
  return BigInt(ms) * nanosPerMillisecond;
}

/** Parse Firestore UTC update/commit times without discarding sub-millisecond digits. */
export function firestoreRevisionInstant(value: unknown): bigint | undefined {
  if (typeof value !== "string") return;
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{3}(?:\d{3}){0,2}))?Z$/.exec(value);
  if (!match) return;
  const seconds = Date.parse(match[1] + "Z");
  if (!Number.isSafeInteger(seconds) || new Date(seconds).toISOString().slice(0, 19) !== match[1]) return;
  return millisecondInstant(seconds) + BigInt((match[2] ?? "").padEnd(9, "0"));
}
