import { randomBytes } from "node:crypto";
import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import { mondayOfKey, todayInZone } from "@/lib/hubWeek";
import { handleTraining265, syntheticRateLimiter, type Training265Dependencies, type Training265Endpoint } from "./http";
import { hostedTraining265 } from "./hosted";
import { SyntheticPairingStore, Training265Pairing } from "./pairing";

const localhost = new Set(["localhost", "127.0.0.1", "[::1]"]);
type SyntheticServices = Omit<Training265Dependencies, "ownerOrigin">;
type FixtureGlobal = typeof globalThis & {
  training265SyntheticServices?: SyntheticServices;
  training265HostedServices?: Training265Dependencies;
};

function loopbackOrigin(request: Request): string | undefined {
  const url = new URL(request.url);
  if (!localhost.has(url.hostname)) return;

  // Next dev can normalize the URL hostname to localhost. Honor the browser's
  // actual loopback host only when it uses the same expected listener port.
  const host = request.headers.get("Host") ?? url.host;
  if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(host)) return;
  const browserUrl = URL.parse(`${url.protocol}//${host}`);
  if (browserUrl?.port === url.port) return browserUrl.origin;
}

function syntheticDependencies(request: Request): Training265Dependencies | undefined {
  if (process.env.NODE_ENV !== "development" ||
      process.env.NEXT_PUBLIC_TRAINING_265_SYNTHETIC !== "true" ||
      process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID !== "demo-training-265" ||
      process.env.NEXT_PUBLIC_USE_PROD_FIRESTORE === "true" ||
      !["localhost:9099", "127.0.0.1:9099"].includes(process.env.FIREBASE_AUTH_EMULATOR_HOST ?? "")) return;
  const ownerOrigin = loopbackOrigin(request);
  if (!ownerOrigin) return;

  try {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON ?? "{}");
    if (serviceAccount.project_id !== "demo-training-265") return;
  } catch {
    return;
  }

  const state = globalThis as FixtureGlobal;
  const services = state.training265SyntheticServices ??= {
    pairing: new Training265Pairing(new SyntheticPairingStore(), randomBytes(32)),
    rateLimit: syntheticRateLimiter(),
    verifyOwner: verifyHubOwner,
    reader: {
      async readPlans() {
        const weekStart = mondayOfKey(todayInZone(new Date()));
        return [{
          id: "synthetic-running-plan",
          data: {
            status: "active", name: "Example training plan", startDate: weekStart, createdAt: weekStart,
            weeks: [{ weekNumber: 1, entries: [
              { id: "synthetic-easy", weekIndex: 0, weekday: 3, distanceMiles: 4, workoutType: "easy" },
              { id: "synthetic-long", weekIndex: 0, weekday: 6, distanceMiles: 8, workoutType: "long" },
            ] }],
          },
        }];
      },
      async readMatchingInputs() {
        return { workouts: [], overrides: {} };
      },
      async readRaces() {
        return [];
      },
    },
  };
  return { ...services, ownerOrigin };
}

export function training265Request(endpoint: Training265Endpoint, request: Request): Promise<Response> {
  const state = globalThis as FixtureGlobal;
  if (process.env.TRAINING_265_HOSTED_ENABLED === "true") {
    state.training265HostedServices ??= hostedTraining265(process.env);
  }
  const hosted = process.env.TRAINING_265_HOSTED_ENABLED === "true" ? state.training265HostedServices : undefined;
  const wasConfigured = process.env.NODE_ENV === "production" && process.env.VERCEL_ENV === "production" &&
    Boolean(process.env.TRAINING_265_OWNER_ORIGIN);
  return handleTraining265(endpoint, request, hosted ?? syntheticDependencies(request), wasConfigured);
}
