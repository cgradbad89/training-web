"use client";

import React from "react";
import "leaflet/dist/leaflet.css";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AuthGuard } from "@/components/layout/AuthGuard";
import { HubBanner } from "@/components/layout/HubBanner";
import AutoMatchRunner from "@/components/AutoMatchRunner";
import PRComputerRunner from "@/components/PRComputerRunner";
import WeatherBackfillRunner from "@/components/WeatherBackfillRunner";
import { MobileTabBar } from "@/components/layout/MobileTabBar";
import { NAV_ITEMS } from "@/components/layout/navItems";
import { AppDataProvider } from "@/contexts/AppDataContext";
import { ShoeDataProvider } from "@/contexts/ShoeDataContext";
import { HealthDataProvider } from "@/contexts/HealthDataContext";
import { startClientNavigationPerformance } from "@/utils/clientPerformanceStore";

function SideNav() {
  const pathname = usePathname();

  return (
    <nav className="w-52 shrink-0 border-r border-border bg-card hidden lg:flex flex-col py-4 gap-1 px-2">
      {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
        const active = pathname === href || pathname.startsWith(href + "/");
        return (
          <Link
            key={href}
            href={href}
            onClick={() => startClientNavigationPerformance(href)}
            className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
              active
                ? "bg-primary/10 text-primary"
                : "text-textSecondary hover:bg-surface hover:text-textPrimary"
            }`}
          >
            <Icon size={16} />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isHealthRoute =
    pathname === "/health" || pathname.startsWith("/health/");

  const isAnnualRoute = pathname === "/annual-insights";
  const backgroundTrainingActive = !isHealthRoute && !isAnnualRoute;

  const appShell = (
    <div className="flex flex-col min-h-screen">
      <HubBanner />
      <div className="flex flex-1 overflow-hidden">
        <SideNav />
        <main
          className="min-w-0 flex-1 overflow-y-auto bg-surface p-6 lg:pb-6"
          style={{
            paddingBottom: "calc(5rem + env(safe-area-inset-bottom))",
          }}
        >
          {children}
        </main>
      </div>
      <MobileTabBar />
    </div>
  );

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
              {appShell}
            </ShoeDataProvider>
          </HealthDataProvider>
        </AppDataProvider>
      )}
    </AuthGuard>
  );
}
