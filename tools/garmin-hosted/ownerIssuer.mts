import { createServer } from "node:http";
import { Readable } from "node:stream";
import { issuerHandler } from "../../src/lib/garmin/ownerIssuer.server";
import { hostTrust, roles } from "../../src/lib/garmin/ownerHost.server";
import { metadataGoogle } from "../../src/lib/garmin/ownerCloud.server";
import { requireR1 } from "../../src/lib/garmin/routineContracts.server";

import { maxOutdoorRequest } from "../../src/lib/garmin/routineOutdoor.server";
import { qualifyOwnerSdk } from "../garmin-private-worker/ownerSdk.mts";

try {
  const trust = hostTrust();
  const role = roles.find((r) => r === process.env.GARMIN_OWNER_ROLE);
  const google = metadataGoogle();
  const observed = await google.observe(AbortSignal.timeout(4000));
  requireR1(
    role &&
      observed.service &&
      observed.revision &&
      (role === "writer"
        ? observed.email === "r1-owner-writer@malignant-metro.iam.gserviceaccount.com"
        : observed.email === trust.callers[role].email),
  );
  if (role==="outdoor") await qualifyOwnerSdk();
  const issue = issuerHandler(role, trust, google);
  const stop = new AbortController();
  const server = createServer(
    { maxHeaderSize: 12288, headersTimeout: 5000, requestTimeout: 5000 },
    async (req, res) => {
      const closed = new AbortController();
      res.once("close", () => closed.abort());
      res.setHeader("cache-control", "private, no-store");
      try {
        requireR1(
          req.method === "POST" &&
            req.url === "/r1/issue" &&
            req.headersDistinct.authorization?.length === 1 &&
            req.headersDistinct["content-type"]?.length === 1 &&
            !req.headers["content-encoding"] &&
            !req.headers["transfer-encoding"] &&
            Number(req.headers["content-length"]) <= (role==="outdoor" ? maxOutdoorRequest : 24576),
        );
        const options: RequestInit & { duplex: "half" } = {
          method: req.method,
          duplex: "half",
          headers: {
            authorization: req.headers.authorization!,
            "content-type": req.headers["content-type"]!,
          },
          body: Readable.toWeb(req) as ReadableStream<Uint8Array>,
          signal: AbortSignal.any([stop.signal, closed.signal]),
        };
        const response = await issue(new Request(trust.endpoints[role] + req.url, options));
        res.statusCode = response.status;
        res.setHeader("content-type", "application/json");
        res.end(await response.text());
      } catch {
        res.statusCode = 403;
        res.end();
      }
    },
  );
  server.maxRequestsPerSocket = 1;
  process.once("SIGTERM", () => {
    stop.abort();
    server.close();
  });
  server.listen(8080, "0.0.0.0");
} catch {
  process.exitCode = 78;
}
