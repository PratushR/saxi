import type { Metadata, Viewport } from "next";
import { Geist_Mono, Inter } from "next/font/google";
import { AccessLine } from "@/components/access-line";
import { BottomNav } from "@/components/bottom-nav";
import { AppBoot } from "@/components/app-boot";
import { BootSplash } from "@/components/boot-splash";
import { billingOpen } from "@/lib/billing/dodo";
import "@/components/mark/mark.css";
import "./globals.css";

const sans = Inter({ variable: "--font-sans", subsets: ["latin"] });
const mono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Saxi",
  description: "Witness the self. Talk for a minute; Saxi keeps the ledger.",
  appleWebApp: { capable: true, title: "Saxi", statusBarStyle: "black-translucent" },
  icons: { apple: "/icons/apple-touch-icon.png" },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0f0a1e" },
  ],
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col pt-[env(safe-area-inset-top)] pb-[calc(4.5rem+env(safe-area-inset-bottom))]">
        {/* Only once billing is live: before that nobody's access ends (DEPLOY_PLAN §3.4a). */}
        {billingOpen() && <AccessLine />}
        {children}
        <BottomNav />
        <AppBoot />
        <BootSplash />
      </body>
    </html>
  );
}
