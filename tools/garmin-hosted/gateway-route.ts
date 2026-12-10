import { after } from "next/server";
import { createGarminHostedGateway } from "@/lib/garmin/hostedGateway";

export const runtime = "nodejs";
export const maxDuration = 60;

let gateway: ReturnType<typeof createGarminHostedGateway> | undefined;
async function handle(request: Request, method: "GET" | "POST") {
  try {
    gateway ??= createGarminHostedGateway(after);
    return await gateway(request, method);
  } catch {
    return Response.json({ error: "Garmin synchronization is unavailable" }, {
      status: 503, headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
    });
  }
}
export const GET = (request: Request) => handle(request, "GET");
export const POST = (request: Request) => handle(request, "POST");
