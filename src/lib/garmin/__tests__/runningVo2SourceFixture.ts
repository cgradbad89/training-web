import type { RunningLive } from "../runningVo2Authority.server";
import { createHmac } from "node:crypto";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import type { ClientRequest, IncomingMessage } from "node:http";
import { composeD27Sync } from "../../../../tools/garmin-private-worker/d27Provider.mts";
import type { RunningWorker } from "../../../../tools/garmin-private-worker/d27Running.mts";
import { fixtureResponse, fixtureScheduler } from "./runningVo2ActivationFixture";
import type { RunningAccess } from "../runningVo2Journal.server";
import type { GarminTransport } from "../client";

const key = () => Buffer.alloc(32, 11);
const account = "invented-running";
const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
export const syntheticDigest = createHmac("sha256", key()).update(JSON.stringify(account)).digest("hex");

type Options = {
  live?: RunningLive; account?: string; uid?: string; policyRevision?: string; noRunning?: boolean;
  failPublication?: boolean; mime?: string; encoding?: string;
};

/** Simulate only the system boundaries. Use the real worker composition,
 * discovery session, account check, daily decoder and post-settlement lane. */
export function sourceFixture(db: RunningWorker["db"], access: RunningAccess, now: () => number,
  reply: () => Promise<ReturnType<typeof fixtureResponse>>, options: Options = {}) {
  const { store, base } = fixtureScheduler(db, access, now, {
    accountDigest: syntheticDigest, sendOnce: async () => { throw Error("unexpected fixture path"); },
  });
  const tally = { logins: 0, summaries: 0, sleep: 0, published: 0, closes: 0, urls: [] as string[], secure: true };
  let signal: AbortSignal | undefined;
  const token = () => [part({ alg: "RS256" }),
    part({ exp: Math.floor(now() / 1000) + 600, garmin_guid: options.account ?? account }), "c2ln"].join(".");
  const sendOnce: GarminTransport = async req => {
    const url = new URL(req.url);
    let body: string;
    if (req.method === "POST") {
      tally.logins++;
      body = token();
    } else {
      if (req.authorization !== "Bearer " + token()) throw Error("Unexpected session");
      if (url.pathname.startsWith("/usersummary-service/")) {
        tally.summaries++;
        body = JSON.stringify({ data: [{ calendarDate: url.searchParams.get("endDate"), movement: { steps: { value: 4321 } } }] });
      } else if (url.pathname.startsWith("/sleep-service/")) {
        tally.sleep++;
        body = "[]";
      } else throw Error("Unexpected ordinary endpoint");
    }
    return { status: 200, close() {}, headers: { get: name => name === "content-type" ? req.accept : null },
      body: (async function* () { yield Buffer.from(body); })() };
  };
  const open: RunningWorker["open"] = (url, init, accept) => {
    const request = new EventEmitter();
    signal = init.signal;
    const headers = new Headers(init.headers as Record<string, string>);
    tally.secure &&= url.origin === "https://personal.connectapi.garmin.com" && init.method === "GET" &&
      !url.hash && !url.username && !url.password && init.rejectUnauthorized === true && init.agent === false &&
      !!init.signal && headers.get("authorization") === "Bearer " + token() &&
      headers.get("accept-encoding") === "identity" && headers.get("cache-control") === "no-store" &&
      headers.get("accept") === "application/json";
    tally.urls.push(url.pathname + url.search);
    return Object.assign(request, { end() {
      void reply().then(result => {
        const incoming = Object.assign(Readable.from(result.chunks), { statusCode: result.status,
          headers: { "content-type": options.mime ?? "application/json", "content-encoding": options.encoding } });
        incoming.once("close", () => { tally.closes++; });
        accept(incoming as unknown as IncomingMessage);
      }, () => request.emit("error", Error("Synthetic transport failure")));
    } }) as unknown as ClientRequest;
  };
  const worker = { access, db, open, live: options.live };
  const policy = { accountDigest: syntheticDigest, accountLineage: "fixture",
    bindingRevision: options.policyRevision ?? "one" };
  const run = composeD27Sync({ store, now, discover: async () => [],
    settle: async () => { throw Error("Unexpected acquisition"); } }, {
    uid: options.uid ?? access.uid, policy, sendOnce, running: options.noRunning ? undefined : worker,
    credential: async role => ({ role, version: policy.bindingRevision, accountLineage: policy.accountLineage,
      apiKey: "invented", continuityKey: key() }),
    async publishHealth(days) {
      if (options.failPublication || days.some(d => d.steps !== 4321)) throw Error("Synthetic publication failed");
      tally.published += days.length;
    },
  });
  return { run, base, store, worker, tally, lastSignal: () => signal };
}

export function inventedPermit(scope: string, live: RunningLive, receipt: string | null) {
  return { scope, generation: 1, role: live.role, issuedAt: live.now(), expiresAt: live.now() + 30000,
    actualMicros: 123, committedMicros: 456, included: true, warned: false, storageBytes: 5000,
    quotaVerified: true, termsVerified: true, independentReview: true, leastPrivilege: true,
    readerDeployed: true, withdrawalTested: true, retentionApproved: true, foregroundSeconds: 60,
    acceptedReceipt: receipt };
}
