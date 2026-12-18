import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ZoneBreakdown } from "@/components/ZoneBreakdown";
import { type RoutePoint } from "@/services/routes";
import { type ZoneBreakdownCache } from "@/utils/zoneBreakdown";
import { computeHRZones, HR_ZONE_MODEL_VERSION } from "@/utils/zones";

const anchors = { maxHr: 185, restingHr: 59 };
const thresholdPace = 480;
const recordedZones: ZoneBreakdownCache = {
  ...anchors,
  hrZoneModelVersion: HR_ZONE_MODEL_VERSION,
  hrZones: computeHRZones([{ bpm: 153, seconds: 123 }], anchors),
  paceZones: [{ zone: 2, label: "Easy", secondsInZone: 87, percent: 100 }],
  thresholdPaceSecPerMile: thresholdPace,
  computedAt: 0,
};

function renderZones(options: { hasRoute: boolean; threshold?: number; points?: RoutePoint[] }) {
  const markup = renderToStaticMarkup(
    <ZoneBreakdown
      hasRoute={options.hasRoute}
      points={options.points ?? []}
      maxHR={anchors.maxHr}
      restingHR={anchors.restingHr}
      thresholdPaceSecPerMile={options.threshold ?? thresholdPace}
      cache={recordedZones}
    />,
  );
  const container = document.createElement("div");
  container.innerHTML = markup;
  return {
    heartRate: container.querySelector('section[aria-label="Heart Rate Zones"]'),
    pace: container.querySelector('section[aria-label="Pace Zones"]'),
    text: container.textContent,
  };
}

describe("Run Detail zones", () => {
  it("shows measured HR and hides matching cached pace for a run without route evidence", () => {
    const { heartRate, pace, text } = renderZones({ hasRoute: false });
    expect(heartRate?.textContent).toContain("2:03 · 100%");
    expect(pace).toBeNull();
    expect(text).not.toContain("Pace Zones");
    expect(text).not.toContain("1:27");
  });

  it("uses qualified cached pace while route points are absent", () => {
    const { pace } = renderZones({ hasRoute: true });
    expect(pace?.querySelector('[title="Z2 Easy: 1:27 (100%)"]')).not.toBeNull();
  });

  it("uses the qualified route samples when the pace cache threshold has changed", () => {
    const threshold = 500;
    const points: RoutePoint[] = [0, 1, 2].map((index) => ({
      index, lat: 40, lng: index / 1000, altitude: 0,
      timestamp: new Date(index * 5000).toISOString(),
      speed: 1609.344 / threshold, hr: null,
    }));
    const { pace } = renderZones({ hasRoute: true, points, threshold });
    expect(pace?.querySelector('[title="Z3 Threshold: 0:10 (100%)"]')).not.toBeNull();
    expect(pace?.querySelector('[title="Z2 Easy: 1:27 (100%)"]')).toBeNull();
  });
});
