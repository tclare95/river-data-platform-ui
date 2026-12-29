import type { Metadata } from "next";
import Link from "next/link";
import { PageMain } from "@/components/container";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "Account deleted", robots: { index: false } };

export default function AccountDeletedPage() {
  return (
    <PageMain className="max-w-copy">
      <PageHeader title="Your account was deleted" />
      <p className="mt-4">
        Your follows and saved views are gone too. Backups are erased within 35 days.
      </p>
      <Link href="/" className="link mt-6 inline-block">
        Back to map
      </Link>
    </PageMain>
  );
}
