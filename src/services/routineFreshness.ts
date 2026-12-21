import type { User } from "firebase/auth";

// Each tab owns its own authenticated stream. A delayed frame cannot extend
// a lease; inactivity, backgrounding and auth turnover revoke it immediately.
export async function consumeRevisions(
  response: Response,
  signal: AbortSignal,
  accept: (version: number, until: number, shared?: number) => void,
) {
  if (!response.ok || response.headers.get("content-type") !== "application/x-ndjson" || !response.body)
    throw Error("Unavailable");
  const reader = response.body.getReader(),
    decoder = new TextDecoder("utf8", { fatal: true });
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  let pending = "",
    highest = -1, history = -1;
  try {
    while (!signal.aborted) {
      const chunk = await reader.read();
      if (chunk.done) break;
      signal.throwIfAborted();
      pending += decoder.decode(chunk.value, { stream: true });
      if (pending.length > 2048) throw Error("Invalid lease");
      const lines = pending.split("\n");
      pending = lines.pop()!;
      for (const line of lines) {
        const { version, until, shared } = JSON.parse(line);
        if (version === -2 && until === 0) return true;
        if (version === -1 && until === 0) {
          accept(-1, 0);
          continue;
        }
        const now = Date.now();
        if (
          !Number.isSafeInteger(version) ||
          version < 0 ||
          version < highest ||
          (shared === undefined ? history >= 0 : !Number.isSafeInteger(shared) || shared < 1 || shared < history) ||
          !Number.isSafeInteger(until) ||
          until <= now ||
          until > now + 20000
        )
          throw Error("Invalid lease");
        highest = version;
        history = shared ?? history;
        if (shared === undefined) accept(version, until);
        else accept(version, until, shared);
      }
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}
export async function observeRevisions(
  user: User,
  signal: AbortSignal,
  accept: (version: number, until: number, shared?: number) => void,
) {
  const { auth } = await import("@/lib/firebase");
  const token = await user.getIdToken();
  signal.throwIfAborted();
  if (user !== auth.currentUser) throw Error("Session ended");
  const response = await fetch("/api/garmin/workouts/manual/freshness", {
    method: "POST",
    body: "{}",
    cache: "no-store",
    credentials: "omit",
    mode: "same-origin",
    redirect: "error",
    headers: { "content-type": "application/json", authorization: "Bearer " + token },
    signal,
  });
  return consumeRevisions(response, signal, (version, until, shared) => {
    if (user !== auth.currentUser) throw Error("Session ended");
    if (shared === undefined) accept(version, until);
    else accept(version, until, shared);
  });
}
