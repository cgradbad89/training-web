import { getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import type { HubOwnerAuthResult } from "../hubOwnerAuth";
import { isAuthorizedTrainingUser } from "../trainingAuthorization";

const fixtureOwnerEmail = "garmin-pilot-owner@example.test";

export function createGarminPilotOwnerVerifier(projectId: string, ownerUid: string, fixturesEnabled: boolean) {
  if (!/^training-web-gar-pilot-[a-z0-9]{6}$/.test(projectId) ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(ownerUid)) throw new Error("Invalid Garmin pilot identity");
  const name = "garmin-pilot-" + projectId;
  const app = getApps().find(candidate => candidate.name === name) ?? initializeApp({ projectId }, name);
  return async (request: Request): Promise<HubOwnerAuthResult> => {
    const token = /^Bearer ([A-Za-z0-9_.-]{1,8192})$/i.exec(request.headers.get("Authorization") ?? "")?.[1];
    if (!token) return { ok: false, status: 401, error: "Unauthorized" };
    try {
      const result = await getAuth(app).verifyIdToken(token);
      const allowedEmail = fixturesEnabled
        ? result.email === fixtureOwnerEmail && result.email_verified === true
        : isAuthorizedTrainingUser(result.email, result.email_verified);
      if (result.uid !== ownerUid || !allowedEmail) {
        return { ok: false, status: 403, error: "Forbidden" };
      }
      return { ok: true, uid: result.uid };
    } catch {
      return { ok: false, status: 401, error: "Unauthorized" };
    }
  };
}
