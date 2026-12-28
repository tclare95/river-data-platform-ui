import Link from "next/link";
import { connection } from "next/server";
import { PageMain } from "@/components/container";
import { PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState } from "@/components/states";
import { AccountSession, DeleteAccount, MeasurementAction } from "@/components/community";
import { community, type Item } from "@/lib/community";
import { measurementPath } from "@/lib/labels";

export const metadata = { title: "My measurements" };

const statuses = {
  pending: "Awaiting review",
  approved: "Approved · awaiting collection",
  collecting: "Awaiting publication",
  published: "Published",
  rejected: "Declined",
  unavailable: "No longer published",
};

function Group({
  title,
  items,
  mode,
}: {
  title: string;
  items: Item[];
  mode: "following" | "requests" | "review";
}) {
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-lg font-semibold">{title}</h2>
      {!items.length ? (
        <EmptyState
          title={
            mode === "review"
              ? "No requests awaiting review."
              : mode === "requests"
                ? "No requests yet."
                : "No followed measurements yet."
          }
        />
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {items.map((item) => (
            <li key={item.key} className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div className="min-w-0 wrap-anywhere">
                {item.measurementId ? (
                  <Link className="link font-semibold" href={measurementPath(item.measurementId)}>
                    {item.label}
                  </Link>
                ) : (
                  <p className="font-semibold">{item.label}</p>
                )}
                <p className="text-sm text-ink-muted">
                  {item.reviewIdentity && <>{item.reviewIdentity} · </>}
                  {statuses[item.status]}
                </p>
              </div>
              {mode === "following" && <MeasurementAction action="unfollow" target={item.key} />}
              {mode === "review" && item.status === "pending" && (
                <div className="flex gap-2">
                  <MeasurementAction action="approve" target={item.key} />
                  <MeasurementAction action="reject" target={item.key} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default async function AccountPage() {
  await connection();
  const result = await community("list");
  return (
    <PageMain className="max-w-copy">
      <PageHeader title="My measurements" />
      <Link className="link" href="/">
        Explore stations
      </Link>
      {"error" in result ? (
        <ErrorState className="mt-6" title={result.error} />
      ) : (
        <AccountSession
          userId={result.userId}
          following={result.account.following.map((item) => item.key)}
        >
          <Group title="Following" mode="following" items={result.account.following} />
          <Group title="Collection requests" mode="requests" items={result.account.requests} />
          {result.account.review && (
            <Group title="Review requests" mode="review" items={result.account.review} />
          )}
        </AccountSession>
      )}
      <DeleteAccount />
    </PageMain>
  );
}
