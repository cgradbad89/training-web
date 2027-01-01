// @vitest-environment node
import { get } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { ownerEmulator } from "@/lib/garmin/__tests__/ownerEmulator";
import * as fixtures from "./pointFixtures.ts";
import { preparePointReview } from "./pointReview.ts";
import { owner, type Point } from "./synthetic.ts";

afterEach(() => { vi.restoreAllMocks(); });

// Only the test fixture owns the seed client. Snapshot bodies are encoded as
// strings so an ordinary GET exercises the exact same pinned bytes and stamps.
// No Firebase application, owner credentials, HTTP redirects or SDK retries.
it.skipIf(process.env.D19_EMULATOR !== "isolated")("reads only the preselected points in a fresh demo emulator", async () => {
  const { db, rpc, project, host } = await ownerEmulator();
  try {
    const fixture = fixtures.pointFixtures();
    const pins = fixture.selected.map(({ pin }) => pin);
    const path = (point: Exclude<Point, "detail">, pin: fixtures.Pin) => "users/" + owner +
      (point === "parent" ? "/healthWorkouts/" + pin.workoutId : "/ownerWorkoutControl/" + pin.receiptId);
    const refs = pins.flatMap(pin => [db.doc(path("parent", pin)), db.doc(path("receipt", pin))]);
    const batch = db.batch();
    const signal = new AbortController().signal;
    for (const pin of pins) {
      for (const point of ["parent", "receipt"] as const) {
        batch.create(db.doc(path(point, pin)), { payload: await fixture.reader.get(point, pin, signal) });
      }
    }
    const created = await batch.commit();
    const calls: string[] = [];
    // Pass the review only a frozen get capability via a test mock. Objects
    // remain in the literal fixture, never a storage service or metadata API.
    const reader = Object.freeze({
      async get(point: Point, pin: fixtures.Pin, abort: AbortSignal): Promise<string> {
        const chosen = pins.find(p => p.workoutId === pin.workoutId);
        if (!chosen || JSON.stringify(pin) !== JSON.stringify(chosen)) throw Error("Outside cohort");
        if (point === "detail") return fixture.reader.get(point, pin, abort);
        if (point !== "parent" && point !== "receipt") throw Error("Forbidden point");
        const name = path(point, chosen);
        calls.push(name);
        const url = "/v1/projects/" + project + "/databases/(default)/documents/" + name;
        return new Promise<string>((resolve, reject) => {
          const request = get({ host: "127.0.0.1", port: Number(host.split(":")[1]), path: url,
            signal: abort, agent: false }, response => {
            const chunks: Buffer[] = [];
            let size = 0;
            response.on("data", (chunk: Buffer) => {
              size += chunk.length;
              if (size > 16384) response.destroy(Error("Fixture envelope exceeds limit"));
              else chunks.push(chunk);
            });
            response.on("error", reject);
            response.on("end", () => {
              try {
                const data = JSON.parse(Buffer.concat(chunks).toString());
                if (response.statusCode !== 200 || data.name !== url.slice(4) ||
                    typeof data.fields.payload.stringValue !== "string") throw Error();
                resolve(data.fields.payload.stringValue);
              } catch { reject(Error("Unexpected fixture response")); }
            });
          });
          request.on("error", reject);
        });
      },
    });
    vi.spyOn(fixtures, "pointFixtures").mockReturnValue({ ...fixture, reader });
    const review = preparePointReview("synthetic-only")!;
    const result = await review.inspect(review.manifest, signal);
    expect(result).toMatchObject({ status: "complete", attempted: { documents: 88, objects: 22, requests: 110 },
      counts: { existing: 5, proposed: 14, partial: 1, unqualified: 1, edited: 1 } });
    expect(calls).toEqual(pins.flatMap(p => [path("parent", p), path("receipt", p), path("parent", p), path("receipt", p)]));
    if (result.status !== "complete" || !result.pilot) throw Error("Missing simulated pilot");
    for (const action of ["apply", "verify", "reverse", "verify"] as const) {
      const status = result.pilot.run("synthetic-only", action, signal);
      expect(["applied", "verified", "reversed", "verified-reversal"]).toContain(status);
    }
    expect(calls).toHaveLength(88);
    // Independent proof reads are outside the adapter's meter.
    const after = await db.getAll(...refs);
    expect(after).toHaveLength(44);
    expect(after.every((doc, i) => doc.updateTime?.isEqual(created[i].writeTime))).toBe(true);
  } finally {
    await db.terminate();
    await rpc.close();
  }
}, 30000);
