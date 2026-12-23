// @vitest-environment node
import { expect, it } from "vitest";
import { ownerEmulator, emulatorPort } from "./ownerEmulator";
import { routineFirestore } from "../../../../tools/garmin-private-worker/routineFirestore.mts";
import { ownerRoot } from "../routineStore.server";
import { firestoreRevisionInstant } from "../routineFirestoreTime.server";

it.skipIf(process.env.D19_EMULATOR !== "isolated")("D19 transport preserves exact server CAS through a clock rollover", async () => {
  const env = await ownerEmulator();
  const clock = { shift: 0, rollover: Infinity };
  const port = emulatorPort(env,clock);
  const broker = routineFirestore("checkPort","demo-training","r1-fixture",port.send);
  const path = ownerRoot("checkPort")+"/authority/control";
  try {
    const store = () => broker.transact(true,async tx => {
      const prior = (await tx.get([path])).get(path);
      await tx.commitOnce([{ path, value: prior ? "second" : "first", expected: prior?.revision }],() => {});
      return prior;
    });
    expect(await store()).toBeUndefined();
    await new Promise(resolve => setTimeout(resolve,10));
    clock.rollover = Date.now();
    const prior = await store();
    expect(prior?.value).toBe("first");
    const after = await broker.transact(false,async tx => (await tx.get([path])).get(path));
    expect(after?.value).toBe("second");
    expect(firestoreRevisionInstant(after?.revision)! - firestoreRevisionInstant(prior?.revision)!).toBeGreaterThan(BigInt(86400e9));
  } finally { await env.rpc.close(); await env.db.terminate(); }
},15000);
