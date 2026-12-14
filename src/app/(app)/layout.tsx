"use client";

import React from "react";
import "leaflet/dist/leaflet.css";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { UserRound } from "lucide-react";
import { AuthGuard } from "@/components/layout/AuthGuard";
import { HubBanner } from "@/components/layout/HubBanner";
import AutoMatchRunner from "@/components/AutoMatchRunner";
import PRComputerRunner from "@/components/PRComputerRunner";
import WeatherBackfillRunner from "@/components/WeatherBackfillRunner";
import { ReportingShell } from "@/components/ui/redesign/ReportingShell";
import { AppDataProvider } from "@/contexts/AppDataContext";
import { ShoeDataProvider } from "@/contexts/ShoeDataContext";
import { HealthDataProvider } from "@/contexts/HealthDataContext";
import { startClientNavigationPerformance } from "@/utils/clientPerformanceStore";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isHealthRoute =
    pathname === "/health" || pathname.startsWith("/health/");

  const isAnnualRoute = pathname === "/annual-insights";
  const backgroundTrainingActive = !isHealthRoute && !isAnnualRoute;

  return (
    <AuthGuard>
      {({ user, sessionEpoch, isSessionCurrent }) => (
        <AppDataProvider
          uid={user.uid}
          sessionEpoch={sessionEpoch}
          isSessionCurrent={isSessionCurrent}
          trainingActive={!isHealthRoute}
        >
          <HealthDataProvider
            uid={user.uid}
            sessionEpoch={sessionEpoch}
            isSessionCurrent={isSessionCurrent}
            healthActive={isHealthRoute}
          >
            {backgroundTrainingActive && (
              <>
                <AutoMatchRunner />
                <PRComputerRunner />
                <WeatherBackfillRunner />
              </>
            )}
            <ShoeDataProvider key={`${user.uid}:${sessionEpoch}`} uid={user.uid} active={backgroundTrainingActive} sessionEpoch={sessionEpoch} isSessionCurrent={isSessionCurrent}>
              <ReportingShell
                application
                pathname={pathname}
                toolbar={<HubBanner />}
                profile={
                  <Link href="/settings?tab=athlete-profile"
                    onNavigate={() => startClientNavigationPerformance("/settings")}>
                    <UserRound size={17} aria-hidden="true" /> Athlete profile
                  </Link>
                }
                renderLink={({ item, current, onSelect }) => {
                  const Icon = item.icon;
                  return (
                    <Link href={item.href} aria-current={current ? "page" : undefined}
                      onNavigate={() => {
                        startClientNavigationPerformance(item.href);
                        onSelect?.();
                      }}>
                      <span aria-hidden="true"><Icon size={19} /></span>
                      <span>{item.label}</span>
                    </Link>
                  );
                }}
              >
                {children}
              </ReportingShell>
            </ShoeDataProvider>
          </HealthDataProvider>
        </AppDataProvider>
      )}
    </AuthGuard>
  );
}
