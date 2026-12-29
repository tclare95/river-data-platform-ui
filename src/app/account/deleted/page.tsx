import type { Metadata } from "next";
import Link from "next/link";
import { PageMain } from "@/components/container";
import { AccountDeleted } from "@/components/community";

export const metadata: Metadata = { title: "Account", robots: { index: false } };

export default function AccountDeletedPage() {
  return (
    <PageMain className="max-w-copy">
      <AccountDeleted />
      <p className="mt-6">
        <Link href="/" className="link">
          Back to map
        </Link>
      </p>
    </PageMain>
  );
}
