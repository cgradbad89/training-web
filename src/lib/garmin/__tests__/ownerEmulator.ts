import { createHash } from "node:crypto";
import type { Transport } from "../../../../tools/garmin-private-worker/routineTransport.mts";
import { requireR1 } from "../routineContracts.server";

export function ownerOperation(ownerID: string, workoutID: string, startMs: number, strength = false) {
  const bytes = Buffer.from(JSON.stringify({ schema: "mea-workout/v1", workoutId: workoutID, source: "healthkit",
    sourceName: "Apple Watch", startMs, endMs: startMs + 600000, durationSeconds: 540,
    ...(strength ? { activityType: "traditional_strength_training", displayType: "Strength", isRunLike: false }
      : { activityType: "running", displayType: "Run", isRunLike: true, distanceMiles: 1, distanceMeters: 1609.344 }) }));
  return { ownerID, workoutID, source: "hk", category: "workouts", policyRevision: 1, payloadRevision: 1,
    operationID: ["v1",Buffer.from(ownerID).toString("base64"),"aGs=",workoutID.toLowerCase(),1].join("."),
    payload: bytes.toString("base64"), payloadDigest: createHash("sha256").update(bytes).digest("base64") };
}

export async function ownerEmulator() {
  const e = process.env, host = e.FIRESTORE_EMULATOR_HOST, project = e.D18_PROJECT;
  requireR1(e.D19_EMULATOR === "isolated" && e.D18_EMULATOR === "isolated" && e.METADATA_SERVER_DETECTION === "none" &&
    project && /^demo-d18-[0-9a-f]{12}$/.test(project) && project === e.NEXT_PUBLIC_FIREBASE_PROJECT_ID &&
    e.D18_DATABASE === "(default)" && e.D19_DATABASE === "r1-fixture" && /^[1-9]\d*$/.test(e.D18_PID ?? "") &&
    e.D18_PORT && /^\d{5}$/.test(e.D18_PORT) && +e.D18_PORT >= 49152 && +e.D18_PORT <= 65535 &&
    host === "127.0.0.1:" + e.D18_PORT && !e.GOOGLE_APPLICATION_CREDENTIALS && !e.FIREBASE_CONFIG &&
    !e.GCLOUD_PROJECT && !e.GOOGLE_CLOUD_PROJECT);
  // Native Node exposes the CommonJS v1 getter on the default export.
  // Vitest can also surface it as a named export.
  const sdk = await import("@google-cloud/firestore");
  const { Firestore } = sdk;
  const v1 = sdk.v1 ?? sdk.default.v1;
  const { grpc } = await import("google-gax");
  const rpc = new v1.FirestoreClient({ projectId: project, servicePath: "127.0.0.1", port: +e.D18_PORT,
    sslCreds: grpc.credentials.createInsecure(), fallback: false });
  const db = new Firestore({ projectId: project, databaseId: "(default)", host, ssl: false, preferRest: false });
  return { db, project, host, rpc };
}

// External clock fixture. Move the entire emulator time axis (including CAS
// preconditions) by whole seconds. Preserve independent server ordering,
// sub-millisecond timestamps and every application payload byte.
export function emulatorPort(env: Awaited<ReturnType<typeof ownerEmulator>>, clock: { shift: number; rollover: number }, productionShape = false) {
  const base = productionShape ? "projects/malignant-metro/databases/training-garmin-private/documents"
    : "projects/demo-training/databases/r1-fixture/documents";
  const target = "projects/"+env.project+"/databases/r1-fixture/documents";
  function translate(stamp: string, inverse: boolean) {
    const at = Date.parse(stamp);
    const offset = clock.shift + (at >= clock.rollover + (inverse ? clock.shift : 0) ? 86400000 : 0);
    return new Date(at + (inverse ? -offset : offset)).toISOString().slice(0,19) + stamp.slice(19);
  }
  const faults = { drop: "", commits: 0 };
  const send: Transport = async q => {
    const url = new URL(q.url);
    requireR1(url.origin === "https://firestore.googleapis.com" && url.pathname.startsWith("/v1/"+base+":") &&
      q.method === "POST" && q.bytes && /^127\.0\.0\.1:\d{5}$/.test(env.host) && /^demo-d18-[0-9a-f]{12}$/.test(env.project));
    const data = JSON.parse(q.bytes.toString());
    if (data.documents) data.documents = data.documents.map((name: string) => name.replace(base,target));
    let lose = false;
    for (const w of data.writes ?? []) {
      w.update.name = w.update.name.replace(base,target);
      if (w.currentDocument.updateTime) w.currentDocument.updateTime = translate(w.currentDocument.updateTime,true);
      if (faults.drop && w.update.name.includes(faults.drop)) lose = true;
    }
    // No outgoing gRPC document name may escape the disposable database.
    for (const name of [...(data.documents ?? []), ...(data.writes ?? []).map((w:{update:{name:string}})=>w.update.name)])
      requireR1(name.startsWith(target+"/"));
    const { rpc } = env;
    const database = target.slice(0,-"/documents".length);
    const options = { retry: null, timeout: 5000 };
    function stamp(t: { seconds?: unknown; nanos?: number | null }) {
      return new Date(Number(t.seconds)*1000).toISOString().slice(0,19) + "." + String(t.nanos ?? 0).padStart(9,"0")+"Z";
    }
    const transaction = data.transaction && Buffer.from(data.transaction,"base64");
    // Use the emulator's public gRPC endpoint. The HTTP proxy requires
    // additional JVM socket access which the isolation policy denies.
    q.signal.throwIfAborted();
    if (url.pathname.endsWith(":beginTransaction")) {
      const [reply] = await rpc.beginTransaction({ database, options:data.options },options);
      return Buffer.from(JSON.stringify({ transaction: Buffer.from(reply.transaction!).toString("base64") }));
    }
    if (url.pathname.endsWith(":rollback")) {
      await rpc.rollback({database,transaction},options);
      return Buffer.from("{}");
    }
    if (url.pathname.endsWith(":batchGet")) {
      const stream = rpc.batchGetDocuments({database,transaction,documents:data.documents},options);
      const rows = [];
      for await (const item of stream) {
        if (item.found) {
          item.found.name = item.found.name.replace(target,base);
          item.found.updateTime = translate(stamp(item.found.updateTime),false);
          rows.push({found:item.found});
        } else rows.push({missing:item.missing.replace(target,base)});
      }
      return Buffer.from(JSON.stringify(rows));
    }
    requireR1(url.pathname.endsWith(":commit") && data.writes);
    for (const w of data.writes) {
      const stamp = w.currentDocument.updateTime;
      if (stamp) w.currentDocument.updateTime = {seconds:Math.floor(Date.parse(stamp)/1000),nanos:Number(stamp.slice(20,-1).padEnd(9,"0"))};
    }
    await q.guard?.();
    const [reply] = await rpc.commit({database,transaction,writes:data.writes},options);
    faults.commits++;
    if (lose) { faults.drop = ""; throw Error("Acknowledgement lost"); }
    return Buffer.from(JSON.stringify({commitTime:stamp(reply.commitTime!),writeResults:reply.writeResults}));
  };
  return { send, faults };
}

// Mock the independently observed service identity only. All SDK methods
// remain bound to the original, endpoint-pinned demo client.
export function sharedDouble(env: Awaited<ReturnType<typeof ownerEmulator>>) {
  requireR1("projectId" in env.db && env.db.projectId === env.project && env.project.startsWith("demo-d18-"));
  return { projectId:"malignant-metro", databaseId:"(default)",
    doc:env.db.doc.bind(env.db), runTransaction:env.db.runTransaction.bind(env.db) } as unknown as typeof env.db;
}
