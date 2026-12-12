import { describe, expect, it } from "vitest";
import fixtures from "../../../../docs/training-265/watch-fixtures.json";
import { addDaysToKey, mondayOfKey, todayInZone, zonedMidnightInstant } from "@/lib/hubWeek";
import { claimSecretPattern, installationIdPattern, pairingCodePattern } from "../pairing";

const minutes = 60_000;
const summaryBackoff = [5, 15, 30];

type TimelineStep = {
  minute: number;
  send: boolean;
  status?: number;
  manual?: boolean;
  cancel?: boolean;
  cache?: string;
  pending?: boolean;
  paired?: boolean;
};

type CacheDates = {
  generatedAt?: string;
  expiresAt?: string;
  localDate?: string;
  weekStart?: string;
};

describe("Training 265 watch handoff fixtures", () => {
  it("keeps the ten summary examples, including status-only errors and successful v1 snapshots", () => {
    expect(fixtures.samples).toHaveLength(10);
    const rateLimit = fixtures.samples.find(({ name }) => name === "rate_limited");
    expect(rateLimit).toMatchObject({ httpStatus: 429, retryAfterSeconds: 300 });
    expect(fixtures.samples.find(({ name }) => name === "unavailable")).toMatchObject({
      httpStatus: 503, body: { planStatus: "unavailable", weeklyPlannedMeters: null, today: null },
    });
    for (const sample of fixtures.samples.filter(({ expect: outcome }) => outcome === "replace_cache")) {
      expect(sample).toMatchObject({
        httpStatus: 200, body: {
          schemaVersion: 1, localDate: sample.watchLocalDate, weekStart: sample.watchWeekStart,
          expiresAt: zonedMidnightInstant(addDaysToKey(sample.watchLocalDate!, 1)).toISOString(),
        },
      });
    }
  });

  it("links creation, status-only claim states, replay, installation labels and owner selections", () => {
    const sample = (name: string) => fixtures.pairingSamples.find((item) => item.name === name)!;
    const created = sample("pairing_created");
    expect(created).toMatchObject({
      endpoint: "pairing", request: {}, httpStatus: 201,
      body: {
        attemptId: expect.stringMatching(installationIdPattern),
        code: expect.stringMatching(pairingCodePattern),
        claimSecret: expect.stringMatching(claimSecretPattern),
      },
    });
    const { attemptId, claimSecret, code } = created.body!;
    const request = { attemptId, claimSecret };
    expect(sample("claim_pending")).toMatchObject({ request, httpStatus: 202, body: null });
    expect(sample("claim_expired")).toMatchObject({ request, httpStatus: 410, body: null });
    expect(sample("owner_approval")).toMatchObject({ request: { action: "approve", code }, httpStatus: 200 });
    const issued = sample("claim_succeeded");
    expect(issued).toMatchObject({
      request, httpStatus: 200, body: {
        credential: expect.any(String), scope: "training-summary:read",
        installationLabel: expect.stringMatching(/^Watch [2-9A-HJ-NP-Z]{6}$/),
      },
    });
    const replay = sample("lost_claim_response_replay");
    expect(replay).toMatchObject({ request, httpStatus: 200, bodyFrom: issued.name });
    expect(sample(replay.bodyFrom!).body).toEqual(issued.body);

    const [first, second] = sample("installations_listed").body!.installations!;
    expect(first).toMatchObject({ id: attemptId, installationLabel: issued.body!.installationLabel });
    expect(second.installationLabel).not.toBe(first.installationLabel);
    expect(sample("replacement_approved")).toMatchObject({
      request: { action: "approve", replaceInstallationId: first.id }, httpStatus: 200,
    });
    const replacement = sample("replacement_claimed");
    expect(replacement.body!.credential).not.toBe(issued.body!.credential);
    expect(replacement.body!.installationLabel).toBe(first.installationLabel);
    expect(sample("revocation_confirmed")).toMatchObject({
      request: { action: "revoke", installationId: second.id }, httpStatus: 200, body: { status: "revoked" },
    });
  });

  // A test-only model of the documented transitions. Each step is one feasible
  // wake (or a local event), with numeric callback codes and no response headers.
  it.each(fixtures.retryScenarios)("$name", (scenario) => {
    const { operation } = scenario;
    const steps: TimelineStep[] = scenario.steps;
    const cachedSample = fixtures.samples.find(({ name }) => name === scenario.cacheFrom);
    let cache: CacheDates | undefined = cachedSample?.body;
    const anchor = Date.parse(cache?.generatedAt ?? "2026-12-10T15:00:00Z");
    let due = scenario.firstDueMinute ?? (operation === "summary" ? 60 : 0);
    let pending = operation === "claim";
    let paired = operation === "summary";
    let failures = 0;
    let retryDate: string | undefined;
    let summaryAfter = 0;
    let claims = 0;

    for (const step of steps) {
      const now = new Date(anchor + step.minute * minutes);
      const localDate = todayInZone(now);
      let cacheAction = cache ? "retained" : undefined;
      if (cache && (Date.parse(cache.expiresAt!) <= now.getTime()
          || cache.localDate !== localDate || cache.weekStart !== mondayOfKey(localDate))) {
        cache = undefined;
        cacheAction = "expired";
      }

      if (step.cancel || (scenario.expiresAtMinute !== undefined && step.minute >= scenario.expiresAtMinute)) {
        pending = false;
      }
      const eligible = step.minute >= due && (
        operation === "create" ? step.manual === true && !pending
          : operation === "claim" ? pending && claims < 3
            : paired && step.minute >= summaryAfter
      );
      expect(eligible, `dispatch at minute ${step.minute}`).toBe(step.send);
      if (eligible) {
        const status = step.status!;
        const transient = status < 0 || status === 429 || status >= 500;
        if (operation === "create") {
          due = step.minute + 5;
          pending = status === 201;
        } else if (operation === "claim") {
          claims += 1;
          due = step.minute + 5;
          if (status === 200) paired = true;
          if (status !== 202 && !transient) pending = false;
        } else if (status === 401 || status === 403) {
          paired = false;
          cache = undefined;
          cacheAction = "cleared";
          failures = 0;
        } else {
          const midnight = zonedMidnightInstant(addDaysToKey(localDate, 1));
          const midnightMinute = (midnight.getTime() - anchor) / minutes;
          summaryAfter = step.minute + 5;
          due = midnightMinute;
          if (retryDate !== localDate) failures = 0;
          retryDate = localDate;
          if (transient && failures < summaryBackoff.length) {
            due = Math.min(midnightMinute, step.minute + summaryBackoff[failures++]);
          }
          if (status === 200) {
            failures = 0;
            cache = {
              generatedAt: now.toISOString(), expiresAt: midnight.toISOString(),
              localDate, weekStart: mondayOfKey(localDate),
            };
            cacheAction = "replaced";
          }
        }
      }

      if (step.cache !== undefined) expect(cacheAction).toBe(step.cache);
      if (step.pending !== undefined) expect(pending).toBe(step.pending);
      if (step.paired !== undefined) expect(paired).toBe(step.paired);
    }
  });
});
