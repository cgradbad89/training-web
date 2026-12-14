import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeReviewServer } from "./serve.mjs";
import { verifySealedExport } from "./verify.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), ".project", "out");
await verifySealedExport(root);
const requests = [];
const server = makeReviewServer(root, (entry) => requests.push(entry));
server.listen(0, "127.0.0.1");
await once(server, "listening");
const { port } = server.address();

async function verifyResponse(path, status, { method = "GET", host = `127.0.0.1:${port}` } = {}) {
  const response = await new Promise((resolve, reject) => {
    const outgoing = request({
      hostname: "127.0.0.1", port, path, method,
      headers: {
        Host: host, Authorization: "Bearer generated-inert-test",
        Cookie: "TW_FIXTURE_PREVIEW=1", "X-TW-Fixture-Preview": "1",
      },
    }, resolve);
    outgoing.on("error", reject);
    outgoing.end();
  });
  assert.equal(response.statusCode, status, `${method} ${path}`);
  assert.match(response.headers["content-security-policy"], /connect-src 'self'/);
  assert.equal(response.headers["cache-control"], "no-store");
  let body = "";
  response.setEncoding("utf8");
  for await (const chunk of response) body += chunk;
  return body;
}

try {
  const serviceRoutes = [
    "/api/coach", "/api/garmin/workouts", "/api/training-265/installations",
    "/api/hub/summary", "/api/race-validation/capture", "/api/cron/fitness", "/api/internal",
  ];
  for (const route of serviceRoutes) {
    await verifyResponse(route + "?fixture=1", 404);
    await verifyResponse(route, 405, { method: "POST" });
  }
  await verifyResponse("/_vercel/insights", 404);
  await verifyResponse("/runs/fixture-unknown-record", 404);
  await verifyResponse("/%2E%2E/package.json", 404);
  await verifyResponse("/login", 421, { host: "unrelated.invalid" });
  for (const page of [
    "/login", "/dashboard", "/runs", "/runs/fixture-apple-river-a",
    "/workouts", "/health", "/routes", "/annual-insights", "/settings", "/coach",
  ]) {
    const response = await verifyResponse(page + "?fixture=1", 200);
    // Generated records are returned only through in-browser fixture composition.
    assert.doesNotMatch(response, /Fixture strength session|Generated reviewer/);
  }
  console.log(`Verified ${requests.length} local HTTP responses including static entry points, denied service routes, write methods, and aliases.`);
} finally {
  server.closeAllConnections();
  server.close();
}
