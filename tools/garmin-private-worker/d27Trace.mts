import { GarminFailure } from "../../src/lib/garmin/execution";
import { SyncFailure } from "../../src/lib/garmin/scheduledSync.server";

type WaitingFor = "dns" | "connection" | "tls" | "reply" | "body";

// Records where a sync stopped, using fixed names and numbers only. Never log a
// message, URL, header, body or activity from here. One shared record is enough
// because the service handles one request at a time.
let requests = 0;
let began = 0;
let step = { name: "authorize", attempt: 1, at: 0, logged: false };
let waitingFor: WaitingFor | null = null;
let status: number | null = null;

export const trace = {
  begin() {
    requests++;
    began = performance.now();
    trace.enter("authorize");
  },
  enter(name: string, attempt = 1) {
    step = { name, attempt, at: performance.now(), logged: false };
    waitingFor = status = null;
  },
  reached(next: WaitingFor, code?: number) {
    waitingFor = next;
    status = code ?? null;
  },
  failed(error: unknown, willRetry = false) {
    if (step.logged) return;
    step.logged = true;
    const now = performance.now();
    console.warn(JSON.stringify({
      event: "garmin_d27_step_failed", step: step.name, attempt: step.attempt, waitingFor, status, willRetry,
      error: error instanceof SyncFailure ? error.reason : error instanceof GarminFailure ? error.code : "other",
      elapsedMs: Math.round(now - step.at), runMs: Math.round(now - began),
      coldStart: requests === 1, serverAgeMs: Math.round(process.uptime() * 1000),
    }));
  },
  // Work between named steps reads or writes the private sync state.
  async run<T>(name: string, work: () => Promise<T>): Promise<T> {
    trace.enter(name);
    try {
      const value = await work();
      trace.enter("sync_state");
      return value;
    } catch (error) {
      trace.failed(error);
      throw error;
    }
  },
};
