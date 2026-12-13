import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { Accounts } from "@/components/community";
import { accountsEnabled } from "@/lib/accounts-enabled";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "River Data Platform",
    template: "%s · River Data Platform",
  },
  description: "Explore river levels, flow and rainfall.",
};

export const viewport: Viewport = {
  themeColor: "#ffffff",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en-GB">
      <body className="flex min-h-dvh flex-col">
        <Accounts enabled={accountsEnabled()}>
          <SiteHeader />
          {children}
          <SiteFooter />
        </Accounts>
      </body>
    </html>
  );
}
