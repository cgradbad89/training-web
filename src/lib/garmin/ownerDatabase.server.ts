import { Firestore } from "@google-cloud/firestore";
import { ownerDatabase, ownerProject } from "./routineOwnerAuthority.server";
import { requireR1 } from "./routineContracts.server";
import type { Google } from "./ownerCloud.server";

// Pool gRPC channels, never a request's participation or selection evidence.
const clients = new Map<string, Firestore>();
export function database(
  name: typeof ownerDatabase | "(default)",
  principal: string,
  identity: () => Google,
) {
  requireR1(!process.env.FIRESTORE_EMULATOR_HOST);
  const key = name + "/" + principal;
  const cached = clients.get(key);
  if (cached) return cached;
  const authClient = {
    async getRequestHeaders() {
      const token = await identity().access("datastore", AbortSignal.timeout(4000));
      return { authorization: "Bearer " + token };
    },
  };
  const client = new Firestore({ projectId: ownerProject, databaseId: name, authClient });
  clients.set(key, client);
  return client;
}
