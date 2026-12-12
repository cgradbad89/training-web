// Private database schema shared with the bounded operator maintenance command.
export const PRIVATE_DATABASE = "training265-private";
export const PRIVATE_COLLECTION = "training265Private";
export const RATE_BUCKETS = [
  "summary", "pairing", "claim", "installations", "approval", "device",
  "summary-work", "owner-work", "pairing-work", "claim-work",
] as const;
export const UTC_DAY_MS = 24 * 60 * 60_000;
