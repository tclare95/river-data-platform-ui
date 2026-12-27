import { PageMain } from "@/components/container";
import { PageHeader } from "@/components/page-header";
import { LoadingState } from "@/components/states";

export default function Loading() {
  return (
    <PageMain className="py-5 sm:py-10">
      <PageHeader title="My Rivers" />
      <LoadingState label="Loading your gauges" className="mt-4" />
    </PageMain>
  );
}
