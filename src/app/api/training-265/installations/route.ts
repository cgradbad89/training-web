import { serviceRoute } from "@/lib/deployment.server";
import { training265Request } from "@/lib/training265/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

const handle = serviceRoute((request: Request) => training265Request("installations", request));

export const GET = handle;
export const HEAD = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
export const OPTIONS = handle;
