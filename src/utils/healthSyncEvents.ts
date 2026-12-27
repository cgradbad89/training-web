// Events carry only a sync timestamp. The channel is scoped to this owner.
const listeners = new Map<string, Set<() => void>>();
const seen = new Map<string, string>();

function receive(uid: string, timestamp: unknown) {
  if (typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp)) ||
      Date.parse(timestamp) <= Date.parse(seen.get(uid) ?? "1970-01-01")) return;
  seen.set(uid, timestamp);
  listeners.get(uid)?.forEach(notify => notify());
}

function channel(uid: string) {
  try {
    if (typeof BroadcastChannel !== "undefined") return new BroadcastChannel("training-health-" + uid);
  } catch { /* Same-tab events still work when the browser denies channels. */ }
}

export function notifyHealthStored(uid: string, ranAt: string) {
  if (seen.get(uid) === ranAt) return;
  receive(uid, ranAt);
  const bus = channel(uid);
  try { bus?.postMessage(ranAt); } finally { bus?.close(); }
}

export function watchHealthStored(uid: string, notify: () => void) {
  const group = listeners.get(uid) ?? new Set();
  group.add(notify);
  listeners.set(uid, group);
  const bus = channel(uid);
  if (bus) bus.onmessage = event => receive(uid, event.data);
  return () => {
    bus?.close();
    group.delete(notify);
    if (!group.size) {
      listeners.delete(uid);
      seen.delete(uid);
    }
  };
}
