import { Suspense } from "react";
import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { AuthProvider } from "@/contexts/AuthContext";
import { HistoryTraversalProvider } from "@/hooks/useHistoryTraversal";
import { buildDeployment } from "@/lib/deployment";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Training",
  description: "Personal running and workout tracker",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const mode = buildDeployment();
  const deploymentSha = process.env.VERCEL_GIT_COMMIT_SHA ?? "local";
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        <meta name="training-deployment-sha" content={deploymentSha} />
      </head>
      <body className="min-h-full flex flex-col bg-gray-50 text-gray-900">
        {mode === "production" || mode === "local" ? (
          <AuthProvider>
            <HistoryTraversalProvider>{children}</HistoryTraversalProvider>
          </AuthProvider>
        ) : mode === "preview" ? (
          <Suspense fallback={null}>
            <AuthProvider>
              <HistoryTraversalProvider>{children}</HistoryTraversalProvider>
            </AuthProvider>
          </Suspense>
        ) : <main>Training services are unavailable in this environment.</main>}
      </body>
    </html>
  );
}
