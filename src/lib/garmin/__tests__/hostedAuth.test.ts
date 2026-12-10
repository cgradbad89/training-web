// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import { TRAINING_WEB_OWNER_EMAIL } from "../../trainingAuthorization";
import { createGarminPilotOwnerVerifier } from "../hostedAuth";

const { verifyIdToken } = vi.hoisted(() => ({ verifyIdToken: vi.fn() }));
vi.mock("firebase-admin/app", () => ({ getApps: () => [], initializeApp: vi.fn() }));
vi.mock("firebase-admin/auth", () => ({ getAuth: () => ({ verifyIdToken }) }));

describe("Garmin pilot owner verification", () => {
  const project = "training-web-gar-pilot-abc123";
  const uid = "enrolled-owner";
  const fixtureEmail = "garmin-pilot-owner@example.test";
  const request = new Request("https://pilot.example", { headers: { Authorization: "Bearer signed.token.value" } });

  it.each([
    { fixturesEnabled: true, email: fixtureEmail, verified: true, tokenUid: uid, status: 200 },
    { fixturesEnabled: true, email: fixtureEmail, verified: true, tokenUid: "different-owner", status: 403 },
    { fixturesEnabled: true, email: fixtureEmail, verified: false, tokenUid: uid, status: 403 },
    { fixturesEnabled: true, email: TRAINING_WEB_OWNER_EMAIL, verified: true, tokenUid: uid, status: 403 },
    { fixturesEnabled: false, email: fixtureEmail, verified: true, tokenUid: uid, status: 403 },
    { fixturesEnabled: false, email: TRAINING_WEB_OWNER_EMAIL, verified: true, tokenUid: uid, status: 200 },
  ])("returns $status for the configured identity mode and verified owner", async ({
    fixturesEnabled, email, verified, tokenUid, status,
  }) => {
    verifyIdToken.mockResolvedValue({ uid: tokenUid, email, email_verified: verified });
    const result = await createGarminPilotOwnerVerifier(project, uid, fixturesEnabled)(request);
    expect(result.ok ? 200 : result.status).toBe(status);
  });
});
