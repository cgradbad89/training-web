// Inspect only generated browser code. Never dump bundle contents on failure.
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";

const mode = process.argv[2];
assert(["preview", "production"].includes(mode), "Specify preview or production");
const chunks = ".next/static/chunks";
const files = (await readdir(chunks, { recursive: true })).filter(name => name.endsWith(".js"));
assert(files.length > 0);
const markers = {
  firebase: /firestore\.googleapis\.com|identitytoolkit\.googleapis\.com|securetoken\.googleapis\.com|firebaseio\.com|malignant-metro/i,
  maps: /maps\.googleapis\.com|tile\.openstreetmap\.org/i,
  weather: /archive-api\.open-meteo\.com/i,
  sibling: /budget-web-rose|dc-catz\.vercel|mea-recipes\.vercel|oracle-web-pied|training-web-rho\.vercel/i,
  services: /oidc\.vercel\.com|ai-gateway\.vercel\.sh|connectapi\.garmin\.com/i,
  instrumentation: /training:client-performance:v1|\[client-performance\]/,
  private: /BEGIN PRIVATE KEY|fixture-secret-canary/,
};
const forbidden = mode === "preview" ? markers : {
  private: markers.private, fixtures: /tw-generated-reviewer|fixture-apple-river-a|00000000-0000-4000-8000-000000000003|fixture-closed-|Start synthetic session|training:synthetic-session/,
};
const violations = new Set();
let generatedSession = false;
let generatedRecords = false;
let liveAuth = false;
for (const file of files) {
  const content = await readFile(join(chunks, file), "utf8");
  for (const [name, pattern] of Object.entries(forbidden)) {
    if (pattern.test(content)) violations.add(name);
  }
  generatedSession ||= content.includes("Start synthetic session");
  generatedRecords ||= content.includes("fixture-apple-river-a");
  liveAuth ||= content.includes("identitytoolkit.googleapis.com");
}
assert.deepEqual([...violations], [], "Unexpected browser markers in " + mode + ": " + [...violations].join(", "));
if (mode === "preview") assert(generatedSession && generatedRecords, "Missing generated session or records");
else assert(liveAuth, "Missing ordinary Firebase Auth implementation");
console.log(mode, "browser chunks verified", files.length, { generatedSession, generatedRecords, liveAuth });
