import Link from "next/link";
import { PageMain } from "@/components/container";
import { PageHeader } from "@/components/page-header";

export default function NotFound() {
  return (
    <PageMain>
      <PageHeader title="Page not found" />
      <Link href="/" className="link mt-6 inline-block">
        Back to map
      </Link>
    </PageMain>
  );
}
