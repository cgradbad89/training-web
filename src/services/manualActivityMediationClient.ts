import { whileGuardedClientOpen } from "./guardedClientDeadline";
import type { ManualMediationCommand } from "./manualActivityMediation.server";

/** Existing browser write may run only when the trusted enrollment capability
 * explicitly says off. An enabled, unknown or failed request never falls back.
 */
export async function dispatchManualActivity<T>(options: {
  capability: "off" | "guarded" | "unknown";
  legacy: () => Promise<T>;
  command?: ManualMediationCommand | { action: "create"; workoutId: string; input: import("@/utils/manualActivity").ManualActivityInput };
  token: () => Promise<string>;
  request?: typeof fetch;
  signal?: AbortSignal;
}): Promise<{ mode: "legacy"; value: T } | { mode: "guarded"; status: "updated" | "deleted" | "created" }> {
  if (options.capability === "off") return { mode: "legacy", value: await options.legacy() };
  const unavailable = () => Error("Manual activity outcome unavailable; refresh before trying again.");
  if (options.capability !== "guarded" || !options.command) throw unavailable();
  const signal = AbortSignal.any([options.signal ?? new AbortController().signal, AbortSignal.timeout(6000)]);
  try {
    signal.throwIfAborted();
    const token = await whileGuardedClientOpen(signal, () => options.token());
    signal.throwIfAborted();
    if (!/^[A-Za-z0-9_.~-]{1,8192}$/.test(token)) throw unavailable();
    const result = await whileGuardedClientOpen(signal, () => (options.request ?? fetch)("/api/manual-activities/guarded", {
      method: "POST", credentials: "omit", mode: "same-origin", redirect: "error", cache: "no-store", signal,
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify(options.command),
    }));
    if (!result.ok) throw unavailable();
    const { status } = await whileGuardedClientOpen(signal, () => result.json());
    signal.throwIfAborted();
    if (status !== (options.command.action === "edit" ? "updated" : options.command.action === "create" ? "created" : "deleted")) throw unavailable();
    return { mode: "guarded", status };
  } catch { throw unavailable(); }
}

/** The captured review travels with the dialog, never refreshed during submit. */
export async function readManualActivityReview(workoutId: string, token: () => Promise<string>,
  caller: AbortSignal, request: typeof fetch = fetch): Promise<import("./manualActivityReview.server").ManualReview> {
  if (!/^manual_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(workoutId)) throw Error("Manual review unavailable");
  const signal = AbortSignal.any([caller, AbortSignal.timeout(5000)]);
  const bearer = await whileGuardedClientOpen(signal, token);
  signal.throwIfAborted();
  if (!/^[A-Za-z0-9_.~-]{1,8192}$/.test(bearer)) throw Error("Manual review unavailable");
  const result = await whileGuardedClientOpen(signal, () => request("/api/manual-activities/guarded?workoutId=" + workoutId, {
    credentials: "omit", mode: "same-origin", redirect: "error", cache: "no-store", signal,
    headers: { authorization: "Bearer " + bearer },
  }));
  if (!result.ok || result.redirected) throw Error("Manual review unavailable");
  const { review } = await whileGuardedClientOpen(signal, () => result.json());
  signal.throwIfAborted();
  if (review?.workoutId !== workoutId || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{9}Z$/.test(review.revision) ||
      !review.input || Object.keys(review.input).sort().join(",") !==
        "avgHeartRate,calories,distanceMiles,durationSeconds,kind,localDate,localTime,notes,title") throw Error("Manual review unavailable");
  return Object.freeze({ workoutId, revision: review.revision, input: Object.freeze({ ...review.input }) });
}
