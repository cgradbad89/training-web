import { activityId } from "../providerResponses";
import { fitDecoder } from "../fitLimits.mjs";
import { normalizeFitProjection } from "../fitNormalization";
import { sha256, type GarminNormalizedResult } from "../stagingCodec";

export const id = activityId("9223372036854775806");
export const sourceDate = "2024-11-08";
export const sourceTimeZone = "America/New_York";
export const startTimeGMT = sourceDate + "T15:00:00";
export const startMs = Date.parse(startTimeGMT + "Z");
export const fitStart = (startMs - Date.UTC(1989, 11, 31)) / 1_000;
export const summaryDTO = { distance: 1609.344, duration: 600, elapsedDuration: 600 };

export function decoded(hr = 130, count = 3, content = "first"): GarminNormalizedResult {
  const result = normalizeFitProjection({
    environment: "outdoor", manual: false,
    sessions: [{ sport: 1, startTime: fitStart, elapsedSeconds: 600, timerSeconds: 600, distanceM: summaryDTO.distance }],
    events: [], laps: [],
    records: Array.from({ length: count }, (_, ordinal) => ({
      ordinal, timestamp: fitStart + ordinal, heartRate: hr, positionLat: ordinal, positionLong: -ordinal,
    })),
  });
  if (result.status !== "normalized") throw new Error("fixture normalization failed");
  return {
    ...result,
    evidence: {
      ...result.evidence,
      fitSha256: sha256(content), fitProfileVersion: 21184, protocolVersion: 16,
      counts: { definitions: 4, messages: count + 2, fieldValues: count * 4 + 4, records: count, events: 0, laps: 0, sessions: 1 },
      archiveSha256: sha256("fixture ZIP"), archiveBytes: 512, compressedBytes: 256, uncompressedBytes: 256,
      parserVersion: fitDecoder.parserVersion, decoderProfileVersion: fitDecoder.profileVersion, decoderCommit: fitDecoder.commit,
    },
  };
}
