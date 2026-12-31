import { afterEach, expect, it, vi } from "vitest";
import { watchRuns, combinedRuns, incompleteRuns, invalidateRoutineRuns, routineById } from "./routineRuns";
const identity = vi.hoisted(() => ({ currentUser: { uid: "test", getIdToken: async () => "synthetic" } }));
vi.mock("@/lib/firebase", () => ({ auth: identity }));
const workoutId = "230b44e4-1fbc-4785-9603-85ae0df3b500";
const run = {
  workoutId,
  activeGeneration: "a".repeat(64),
  publicationRevision: 1,
  startMs: 1780000000000,
  importedMs: 1780001000000,
  timerSeconds: 510,
  elapsedSeconds: 560,
  distanceMeters: 1609.344,
};
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
it("blocks stale owner responses, missing pages, old generations and reappearing withdrawn IDs", async () => {
  vi.stubEnv("NEXT_PUBLIC_GARMIN_R1_FIXTURE", "true");
  vi.stubEnv("NEXT_PUBLIC_FIREBASE_PROJECT_ID", "demo-training");
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  let push!: (version: number) => void;
  send.mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        start(controller) {
          push = (version) =>
            controller.enqueue(
              new TextEncoder().encode(JSON.stringify({ version, until: Date.now() + 19000 }) + "\n"),
            );
        },
      }),
      { headers: { "content-type": "application/x-ndjson" } },
    ),
  );
  const changed = vi.fn();
  const stop = watchRuns("test", changed);
  push(1);
  await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(true));
  const page = (version: number, rows = [run], next: number | null = null) =>
    Response.json({ version, rows, next });
  send
    .mockResolvedValueOnce(page(1))
    .mockResolvedValueOnce(page(1))
    .mockResolvedValueOnce(page(0))
    .mockResolvedValueOnce(page(2, [{ ...run, activeGeneration: "b".repeat(64) }]))
    .mockResolvedValueOnce(page(2, [run], 20))
    .mockResolvedValueOnce(page(2, []))
    .mockResolvedValueOnce(page(3));
  const load = () => combinedRuns("test", []);
  expect(await load()).toHaveLength(1);
  expect(incompleteRuns()).toBe(false);
  expect((await routineById("test", workoutId))?.distanceMiles).toBe(1);
  await expect(load()).rejects.toThrow();
  expect(incompleteRuns()).toBe(true);
  push(2);
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(3));
  await expect(load()).rejects.toThrow();
  await expect(load()).rejects.toThrow();
  expect(await load()).toEqual([]);
  push(3);
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(4));
  await expect(load()).rejects.toThrow();
  send.mockImplementationOnce(async () => {
    identity.currentUser = { ...identity.currentUser };
    return page(4);
  });
  await expect(load()).rejects.toThrow();
  send.mockImplementationOnce(async () => {
    invalidateRoutineRuns();
    return page(5);
  });
  await expect(load()).rejects.toThrow();
  stop();
});

it("drops incomplete totals on hiding or disconnect, and only replaces a planned stream", async () => {
  vi.stubEnv("NEXT_PUBLIC_GARMIN_R1_FIXTURE", "true");
  vi.stubEnv("NEXT_PUBLIC_FIREBASE_PROJECT_ID", "demo-training");
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = () => new Response(new ReadableStream({ start(c){controller=c;} }),
    {headers:{"content-type":"application/x-ndjson"}});
  const send=vi.fn().mockImplementation(stream);
  vi.stubGlobal("fetch",send);
  const changed=vi.fn();
  const visibility=vi.spyOn(document,"visibilityState","get").mockReturnValue("visible");
  const stop=watchRuns("test",changed);
  try {
    const push=(version:number,until:number)=>controller.enqueue(new TextEncoder().encode(
      JSON.stringify({version,until,shared:5})+"\n"));
    await vi.waitFor(()=>expect(send).toHaveBeenCalledTimes(1));
    push(7,Date.now()+19000);
    await vi.waitFor(()=>expect(changed).toHaveBeenCalledWith(true));
    send.mockResolvedValueOnce(Response.json({version:7,shared:5,next:null,rows:[run]}));
    await combinedRuns("test",[]);
    expect(incompleteRuns()).toBe(false);
    push(-2,0);
    await vi.waitFor(()=>expect(send).toHaveBeenCalledTimes(3));
    expect(incompleteRuns()).toBe(true);
    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(changed).toHaveBeenLastCalledWith(false);
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(()=>expect(send).toHaveBeenCalledTimes(4));
    push(7,Date.now()+19000);
    await vi.waitFor(()=>expect(changed).toHaveBeenLastCalledWith(true));
    controller.close();
    await vi.waitFor(()=>expect(changed).toHaveBeenLastCalledWith(false));
    expect(send).toHaveBeenCalledTimes(4);
    expect(incompleteRuns()).toBe(true);
  } finally { stop(); visibility.mockRestore(); }
});

it("accepts exactly 3200 qualified rows and rejects a nonempty sentinel page", async () => {
  vi.stubEnv("NEXT_PUBLIC_GARMIN_R1_FIXTURE", "true");
  vi.stubEnv("NEXT_PUBLIC_FIREBASE_PROJECT_ID", "demo-training");
  identity.currentUser = { ...identity.currentUser };
  let count = 3200;
  const send = vi.fn(async (_url: string, request: RequestInit) => {
    const { offset } = JSON.parse(String(request.body));
    const rows = Array.from({ length: Math.min(20, count - offset) }, (_, index) => {
      const i = offset + index;
      return {
        ...run,
        workoutId: workoutId.slice(0, -12) + String(i).padStart(12, "0"),
        startMs: run.startMs - i * 3600000,
      };
    });
    return Response.json({ version: 12, rows, next: offset + rows.length < count ? offset + 20 : null });
  });
  send.mockResolvedValueOnce(new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(JSON.stringify({ version: 12, until: Date.now() + 19000 }) + "\n"));
    },
  }), { headers: { "content-type": "application/x-ndjson" } }));
  vi.stubGlobal("fetch", send);
  const ready = vi.fn();
  const stop = watchRuns("test", ready);
  try {
    await vi.waitFor(() => expect(ready).toHaveBeenCalledWith(true));
    expect(await combinedRuns("test", [])).toHaveLength(3200);
    expect(send).toHaveBeenCalledTimes(161);
    expect(incompleteRuns()).toBe(false);
    count++;
    await expect(combinedRuns("test", [])).rejects.toThrow("Stale run history");
    expect(send).toHaveBeenCalledTimes(322);
    expect(incompleteRuns()).toBe(true);
  } finally {
    stop();
  }
});
