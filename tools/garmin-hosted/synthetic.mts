import { timingSafeEqual } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { GarminFailure } from "../../src/lib/garmin/execution";
import { inspectGarminOriginal } from "../../src/lib/garmin/fitIntake";
import type { createGarminManualWorkoutSync } from "../../src/lib/garmin/manualWorkoutSync";
import { definition, fileId, fitFrame, makeZip } from "../../src/lib/garmin/__tests__/fitFixtures";
import { decoded, fitStart, id, summaryDTO } from "../../src/lib/garmin/__tests__/publicationFixtures";
import { createSyntheticTransport } from "./syntheticTransport.mts";

export { claimKeyVersion, credentialVersion, fixtureCredential, target } from "./syntheticTransport.mts";

type Decoder = Parameters<typeof createGarminManualWorkoutSync>[0]["decode"];

export const syntheticTransport = createSyntheticTransport(generatedArchive, summaryDTO);

function generatedArchive() {
  const session = Buffer.alloc(18);
  session[0] = 1;
  session.writeUInt32LE(fitStart, 1);
  session[5] = 1;
  session.writeUInt32LE(summaryDTO.elapsedDuration * 1_000, 6);
  session.writeUInt32LE(summaryDTO.duration * 1_000, 10);
  session.writeUInt32LE(Math.round(summaryDTO.distance * 100), 14);
  const records = [0, 1, 2].map(index => {
    const record = Buffer.alloc(14);
    record[0] = 2;
    record.writeUInt32LE(fitStart + index, 1);
    record.writeInt32LE(index, 5);
    record.writeInt32LE(-index, 9);
    record[13] = 130;
    return record;
  });
  return makeZip(fitFrame(Buffer.concat([
    fileId, definition(1, 18, [[2, 4, 0x86], [5, 1, 0], [7, 4, 0x86], [8, 4, 0x86], [9, 4, 0x86]]), session,
    definition(2, 20, [[253, 4, 0x86], [0, 4, 0x85], [1, 4, 0x85], [3, 1, 2]]), ...records,
  ])));
}

export function syntheticDecoder(stallMs: number): Decoder {
  return async ({ original: input, signal }) => {
    const generated = generatedArchive();
    try {
      if (input.activityId !== id || input.bytes.length !== generated.length || !timingSafeEqual(input.bytes, generated)) {
        throw new GarminFailure("response");
      }
      if (stallMs > 0) await delay(stallMs, undefined, { signal });
      const checked = await inspectGarminOriginal(input, { signal });
      if (checked.status !== "checked") return { verifiedOutdoor: false, result: checked };
      // The normalized projection is an independent generated fixture. This image contains no Garmin decoder SDK.
      const normalized = decoded();
      return { verifiedOutdoor: true, result: { ...normalized, evidence: { ...normalized.evidence, ...checked.evidence } } };
    } finally {
      input.bytes.fill(0);
      generated.fill(0);
    }
  };
}
