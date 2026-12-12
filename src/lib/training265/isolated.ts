import { hostedTraining265, training265OwnerOrigin } from "./hosted";
import { handleTraining265, type Training265Dependencies, type Training265Endpoint } from "./http";

const endpoints = new Set<string>(["summary", "pairing", "claim", "installations"]);
const noStore = { "Cache-Control": "private, no-store", Vary: "Authorization, Origin" };
let services: Training265Dependencies | undefined;

export async function isolatedTraining265Request(request: Request): Promise<Response> {
  const match = /^\/api\/training-265\/([^/]+)$/.exec(new URL(request.url).pathname);
  if (!match || !endpoints.has(match[1])) {
    return Response.json({ error: "not_found" }, { status: 404, headers: noStore });
  }
  const endpoint = match[1] as Training265Endpoint;
  const ownerOrigin = training265OwnerOrigin(process.env.TRAINING_265_OWNER_ORIGIN);
  const isOwner = endpoint === "installations";
  // Only the existing Training Web Settings origin receives browser access.
  if (isOwner && (!ownerOrigin || request.headers.get("Origin") !== ownerOrigin)) {
    return Response.json({ error: "forbidden" }, { status: 403, headers: noStore });
  }
  if (isOwner && request.method === "OPTIONS") {
    const method = request.headers.get("Access-Control-Request-Method");
    const headers = request.headers.get("Access-Control-Request-Headers")?.split(",").map((header) => header.trim().toLowerCase());
    const allowed = (method === "GET" || method === "POST") && !new URL(request.url).search &&
      headers?.every((header) => header === "authorization" || header === "content-type");
    return new Response(null, {
      status: allowed ? 204 : 403,
      headers: {
        ...noStore,
        Vary: `${noStore.Vary}, Access-Control-Request-Method, Access-Control-Request-Headers`,
        ...(allowed && {
          "Access-Control-Allow-Origin": ownerOrigin!,
          "Access-Control-Allow-Methods": "GET, POST",
          "Access-Control-Allow-Headers": "Authorization, Content-Type",
          "Access-Control-Max-Age": "300",
        }),
      },
    });
  }

  let active: Training265Dependencies | undefined;
  if (process.env.TRAINING_265_HOSTED_ENABLED === "true") {
    services ??= hostedTraining265(process.env);
    active = services;
  }
  const response = await handleTraining265(endpoint, request, active, true);
  if (isOwner && ownerOrigin) {
    response.headers.set("Access-Control-Allow-Origin", ownerOrigin);
    response.headers.set("Vary", noStore.Vary);
  }
  return response;
}
