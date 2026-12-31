import { request } from "node:https";
import type { RunningLive } from "../../src/lib/garmin/runningVo2Authority.server";
import { installedRunning } from "../../src/lib/garmin/runningVo2Registration.server";
import type { ClientRequest, IncomingMessage } from "node:http";
import type { RequestOptions } from "node:https";
import type { GarminTransport, GarminTransportResponse } from "../../src/lib/garmin/client";
import { requireR1 } from "../../src/lib/garmin/routineContracts.server";
import { runningVo2ScheduleEnabled } from "../../src/lib/garmin/runningVo2Gate";
import { runningRange } from "../../src/lib/garmin/runningVo2Review.server";
import { routineEasternDay } from "../../src/lib/garmin/routineManualAdmission.server";
import type { ProviderContext } from "../../src/lib/garmin/routineProvider.server";
import type { RunningAccess, runningJournal } from "../../src/lib/garmin/runningVo2Journal.server";

type Open = (url: URL, options: RequestOptions, accept: (response: IncomingMessage) => void) => ClientRequest;
export type RunningWorker = {
  db: Parameters<typeof runningJournal>[0];
  access: RunningAccess;
  live?: RunningLive;
  open: Open;
};

// A static release binding is required even when the schedule gate is open.
// The registered worker never selects the legacy fixture path.
export function registeredRunningWorker(db: RunningWorker["db"], uid: string) {
  if (!runningVo2ScheduleEnabled()) return;
  const bound = installedRunning("worker");
  if (!bound || bound.access.uid !== uid ||
      (bound.live.role !== "qualification" && bound.live.role !== "daily")) return;
  return { db, access: bound.access, live: bound.live, open: request } satisfies RunningWorker;
}

const origin = "https://personal.connectapi.garmin.com";

/** Only an injected HTTPS primitive. No automatic selection from the
 * environment or the ordinary transport. Only the existing authenticated
 * session can supply a resource authorization header. */
export function runningContinuation(uid: string, context: ProviderContext, worker?: RunningWorker) {
  if (!runningVo2ScheduleEnabled() || !worker) return;
  const { access, open } = worker;
  const { accountDigest, accountLineage, bindingRevision } = context.policy;
  const today = routineEasternDay(context.now());
  const date = worker.live?.role === "qualification" ? worker.live.qualificationDate : undefined;
  const window = runningRange({ firstAuthorizedDate: date ?? access.firstDate, today: date ?? today });
  if (!window || !accountDigest || (date && today !== access.firstDate)) return;
  const valid = () => runningVo2ScheduleEnabled() && context.enabled() && uid === access.uid &&
    context.policy.accountDigest === accountDigest && access.accountDigest === accountDigest &&
    context.policy.accountLineage === accountLineage && access.accountLineage === accountLineage &&
    context.policy.bindingRevision === bindingRevision && access.bindingRevision === bindingRevision &&
    routineEasternDay(context.now()) === today;
  if (!valid()) return;

  let spent = false;
  const exchange: GarminTransport = async input => {
    requireR1(!spent && valid() && input.url === origin + window.path && input.method === "GET" &&
      input.redirect === "error" && input.accept === "application/json" &&
      /^Bearer [A-Za-z0-9_.-]+$/.test(input.authorization));
    spent = true;
    input.signal.throwIfAborted();
    const url = new URL(origin + window.path);
    return new Promise<GarminTransportResponse>((resolve, reject) => {
      const fail = () => reject(Error("Running exchange unavailable"));
      const request = open(url, {
        method: "GET", agent: false, rejectUnauthorized: true, maxHeaderSize: 16384,
        signal: input.signal, headers: {
          Authorization: input.authorization, Accept: input.accept,
          "Accept-Encoding": "identity", "Cache-Control": "no-store",
        },
      }, incoming => {
        const close = () => { incoming.destroy(); };
        incoming.on("error", () => undefined);
        const status = incoming.statusCode ?? 0;
        if (input.signal.aborted || !valid()) { close(); fail(); return; }
        if (status !== 200 && status !== 204) close();
        else input.signal.addEventListener("abort", close, { once: true });
        resolve({ status, body: incoming, headers: { get(name) {
          const value = incoming.headers[name.toLowerCase()];
          return Array.isArray(value) ? value.join(", ") : value ?? null;
        } }, close() {
          input.signal.removeEventListener("abort", close);
          close();
        } });
      });
      request.once("error", fail);
      request.end();
    });
  };
  return { query: window.query, exchange };
}
