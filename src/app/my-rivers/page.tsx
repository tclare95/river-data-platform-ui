import type { Metadata } from "next";
import { connection } from "next/server";
import { PageMain } from "@/components/container";
import { MyRivers } from "@/components/my-rivers/my-rivers";
import { SavedViews } from "@/components/my-rivers/saved-views";
import { PageHeader } from "@/components/page-header";
import { FixtureNote } from "@/components/provenance";
import { ErrorState } from "@/components/states";
import { loadFollowed } from "@/lib/followed";
import { getRdpMode } from "@/lib/rdp/server";

export const metadata: Metadata = { title: "My Rivers" };

export default async function MyRiversPage() {
  await connection();
  const followed = await loadFollowed();
  return (
    <PageMain className="py-5 sm:py-10">
      <PageHeader title="My Rivers" />
      {getRdpMode() === "fixture" ? <FixtureNote className="mt-2" /> : null}
      {followed.source === "error" ? (
        <>
          <ErrorState
            className="mt-4"
            title={followed.title}
            action={
              // A document request, so a failed page is read again.
              // eslint-disable-next-line @next/next/no-html-link-for-pages
              <a className="link" href="/my-rivers">
                Retry
              </a>
            }
          />
          <SavedViews gauges={[]} />
        </>
      ) : (
        <MyRivers
          follows={
            followed.source === "account"
              ? followed.follows.map(({ key, label, measurementId }) => ({
                  key,
                  label,
                  measurementId,
                }))
              : null
          }
        />
      )}
    </PageMain>
  );
}
