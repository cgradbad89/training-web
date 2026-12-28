import { createServer } from "node:http";
import { database } from "../../src/lib/garmin/ownerDatabase.server";
import { detailObjects, parseStoredDetail, workoutSummary, type StoredDetail } from "../../src/lib/garmin/d27Detail.server";
import { storeDailyHealth } from "../../src/lib/garmin/dailyHealthPublication.server";
import { exact, requireR1 } from "../../src/lib/garmin/routineContracts.server";
import { runBackfillFloor } from "../../src/lib/garmin/runLimits";
import { allRunsEnabled, ineligible, logSyncFailure } from "../../src/lib/garmin/scheduledSync.server";
import { standingOwnerInventory } from "../../src/services/ownerWorkoutInventory.server";
import { account, environment, reply, requestJson, serviceIdentity, verifyCaller } from "../garmin-private-worker/d27Identity.mts";

const { google, audience, uid } = await serviceIdentity("coverage", "training-web-garmin-r1-coverage", AbortSignal.timeout(5000));
const subject = environment("GARMIN_D27_WORKER_SUBJECT", /^\d{10,30}$/);
const verify = verifyCaller(account("worker"), subject, audience);
const db = database("(default)", account("coverage"), () => google);
const allRuns = allRunsEnabled(process.env.GARMIN_D27_ALL_RUNS);
const objects = detailObjects(google);

createServer(async (request, response) => {
  const signal = AbortSignal.timeout(20_000);
  try {
    if (request.url !== "/d27/publish" && request.url !== "/d27/daily-health" &&
        !(allRuns && request.url === "/d27/recorded")) return reply(response, 404, {});
    const caller = await verify(request, signal);
    if (request.url === "/d27/recorded") {
      const raw = await requestJson(request, signal, 256);
      exact(raw, "startMs until");
      const { startMs, until } = raw as { startMs: number; until: number };
      const current = () => !signal.aborted && Date.now() < Math.min(until, caller.expires);
      requireR1(Number.isSafeInteger(startMs) && startMs >= runBackfillFloor && Number.isSafeInteger(until) &&
        until <= Date.now() + 120_000 && current());
      const recorded = await standingOwnerInventory(db, uid, current).recordedAt(startMs);
      requireR1(current());
      return reply(response, 200, { recorded });
    }
    if (request.url === "/d27/daily-health") {
      const batch = await requestJson(request, signal, 32_768);
      exact(batch, "days until");
      const { days, until } = batch as { days: unknown; until: number };
      requireR1(Number.isSafeInteger(until) && until <= Date.now() + 120_000);
      const stored = await storeDailyHealth(db, uid, days,
        () => !signal.aborted && Date.now() < Math.min(until, caller.expires));
      return reply(response, 200, { stored });
    }
    const raw = await requestJson(request, signal, 2048);
    const body = raw as { claim: string; id: string; startMs: number; workoutId: string; backfillDate?: string;
      object: StoredDetail; until: number; importedMs: number };
    const fields = "claim id startMs workoutId object until importedMs";
    exact(raw, body.backfillDate === undefined ? fields : fields + " backfillDate");
    exact(body.object, "key generation sha256 bytes");
    // The stored detail says which kind this is. Here "running" only reaches the
    // exclusion and cutoff checks that apply to every kind.
    requireR1(/^[a-f0-9]{64}$/.test(body.claim) && /^[1-9]\d{0,18}$/.test(body.id) &&
      Number.isSafeInteger(body.startMs) && Number.isSafeInteger(body.importedMs) && body.importedMs <= Date.now() &&
      Number.isSafeInteger(body.until) && body.until > Date.now() && body.until <= Date.now() + 120_000 &&
      !ineligible({ id: body.id, startMs: body.startMs, type: "running" }, { allRuns }));
    const current = () => !signal.aborted && Date.now() < Math.min(body.until, caller.expires);
    const object = body.object as StoredDetail;
    const detail = parseStoredDetail(await objects.read(body.claim, object, signal), { id: body.id, startMs: body.startMs });
    const summary = workoutSummary(detail, body.workoutId, object.sha256, 1, body.importedMs, allRuns);
    const inventory = standingOwnerInventory(db, uid, current);
    const outcome = await inventory.publishGarmin({ claim: body.claim, id: body.id, startMs: body.startMs,
      backfillDate: body.backfillDate, object, summary }, current, allRuns, detail);
    reply(response, 200, { outcome });
  } catch (error) { logSyncFailure("publisher", error); reply(response, 409, { error: "Publication unavailable" }); }
}).listen(8080, "0.0.0.0");
