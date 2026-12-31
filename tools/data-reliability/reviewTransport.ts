import { get } from "node:http";
import { Readable } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import { digest, requireR1 as check } from "@/lib/garmin/routineContracts.server";
import { reviewPlan, type Redemption, type Review, type Ticket } from "./reviewAuthority";
import { admitReview, type SingleGet } from "./zoneAssessment";

// Small synchronous interface so no service imports a database runtime.
export type Ledger = {
  readonly isTransaction: boolean;
  prepare(sql: string): {
    run(...args: (string | number)[]): { changes: number | bigint };
    get(id: string): Record<string, unknown> | undefined;
  };
};

// Pre-provisioned issuer store, outside the diagnostic principal. A unique
// primary key and durable commit precede access. No deletion on lost ACK.
export function redemptionLedger(db: Ledger): Redemption {
  const spend = db.prepare("INSERT INTO spent(id,expires) VALUES (?,?) ON CONFLICT(id) DO NOTHING");
  return Object.freeze({
    async consume(key: string, expires: number) {
      check(!db.isTransaction && /^[a-f0-9]{64}$/.test(key) && expires > Date.now());
      return spend.run(key, expires).changes === 1;
    },
  });
}

export function isolatedHost(project: string) {
  const e = process.env;
  check(e.D18_EMULATOR === "isolated" && e.D19_EMULATOR === "isolated" && e.METADATA_SERVER_DETECTION === "none" &&
    /^demo-d18-[0-9a-f]{12}$/.test(project) && e.D18_PROJECT === project && e.NEXT_PUBLIC_FIREBASE_PROJECT_ID === project &&
    e.D18_DATABASE === "(default)" && e.D19_DATABASE === "r1-fixture" && /^[1-9]\d*$/.test(e.D18_PID ?? "") &&
    e.D18_PORT && /^\d{5}$/.test(e.D18_PORT) && +e.D18_PORT >= 49152 && +e.D18_PORT <= 65535 &&
    e.FIRESTORE_EMULATOR_HOST === "127.0.0.1:" + e.D18_PORT && !e.GOOGLE_APPLICATION_CREDENTIALS &&
    !e.FIREBASE_CONFIG && !e.GCLOUD_PROJECT && !e.GOOGLE_CLOUD_PROJECT);
  return e.FIRESTORE_EMULATOR_HOST;
}

type Admission = NonNullable<Parameters<typeof admitReview>[0]>;
type Isolated = Omit<Admission, "get"> & {
  generation(name: string, generation: string, limit: number, signal: AbortSignal): Promise<Response>;
};

// No generic URL or exposed GET. There is no transport for a real resource.
// One fixed method, destination, object generation and cursor per operation.
export async function openReview(input: Isolated | undefined, ticket: Ticket, signal: AbortSignal) {
  try {
    check(input && input.trust.mode === "isolated-emulator" && typeof input.generation === "function");
    const { project, approvedDigest } = input.trust;
    const host = isolatedHost(project);
    const generation = input.generation;
    let index = 0;
    const read: SingleGet = async (point, abort) => {
      check(!abort.aborted && host === isolatedHost(project));
      const expected = plan[index++];
      check(expected && isDeepStrictEqual(point, { ...expected, method: "GET", redirect: "error", retries: 0 }));
      if (expected.kind === "object") return generation(expected.name, expected.generation, expected.limit, abort);
      return new Promise((resolve, reject) => {
        get({ host: "127.0.0.1", port: +host.split(":")[1], path: "/v1/" + expected.name,
          agent: false, signal: abort, maxHeaderSize: 8192 }, res => {
          try {
            const length = res.headers["content-length"];
            check(res.statusCode === 200 || res.statusCode === 404);
            resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, {
              status: res.statusCode, headers: length ? { "content-length": length } : {},
            }));
          } catch (error) { res.destroy(); reject(error); }
        }).on("error", reject);
      });
    };
    const copy = structuredClone(ticket);
    const admitted = await admitReview({ ...input, get: read }, copy, signal);
    check(admitted);
    const grant: Review = JSON.parse(copy.body);
    check(digest(grant) === approvedDigest && grant.selection.project === project);
    const plan = reviewPlan(grant).plan;
    return admitted;
  } catch { return null; }
}
