import { buildDeployment, deployment, type Deployment } from "./deployment";

export function serverDeployment(): Deployment {
  const build = buildDeployment();
  const runtime = deployment(process.env, build === "local" && process.env.NODE_ENV === "development");
  return runtime === build ? runtime : "closed";
}

export function permitsServices() {
  const mode = serverDeployment();
  return mode === "production" || mode === "local";
}

export function serviceDenied() {
  return Response.json({}, {
    status: 404,
    headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}

// Route modules can be invoked independently of Next's proxy. Check again
// before reading any request property or selecting an integration.
export function serviceRoute<T extends Request>(handler: (request: T) => Response | Promise<Response>) {
  return async (request: T) => permitsServices() ? handler(request) : serviceDenied();
}
