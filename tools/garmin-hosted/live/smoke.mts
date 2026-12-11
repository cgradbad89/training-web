// Pipe the generated program to the private image's Node 24 stdin with --network none.
import { createHash } from "node:crypto";
import { makeZip, syntheticFit } from "../../../src/lib/garmin/__tests__/fitFixtures.ts";
const fit = syntheticFit();
const archive = makeZip(fit, { method: 8 });
const expected = createHash("sha256").update(fit).digest("hex");
process.stdout.write(`
import assert from "node:assert/strict";
import { decodeGarminPilotOriginal } from "./src/lib/garmin/fitIntake.ts";
const bytes = Buffer.from("${archive.toString("base64")}", "base64");
const original = {activityId: "1", contentType: "application/x-zip-compressed", bytes};
const source = {environment:"outdoor", manual:false, structured:false};
const decode = (input, options) => decodeGarminPilotOriginal(input, source, options);
assert.equal(process.getuid(), 1000);
assert.equal((await decode(original)).code, "decoder-unavailable");
process.env.GARMIN_PILOT_ENABLED = "true";
const started = performance.now();
const success = await decode(original);
assert.equal(success.status, "normalized");
assert.equal(success.evidence.fitSha256, "${expected}");
const elapsedMs = Math.ceil(performance.now()-started);
assert.equal((await decode({...original,bytes:Buffer.from([0])})).status, "rejected");
assert.equal((await decode({...original,bytes:Buffer.alloc(8*1024*1024+1)})).code, "limit");
assert.equal((await decode(original,{timeoutMs:1})).code, "timeout");
assert.equal((await decode(original,{signal:AbortSignal.abort()})).code, "cancelled");
assert.equal((await decode(original)).status, "normalized");
console.log(JSON.stringify({node:process.version,arch:process.arch,elapsedMs,peakKiB:process.resourceUsage().maxRSS}));
`);
