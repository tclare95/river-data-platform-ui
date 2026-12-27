import { nationalQuery } from "@/lib/station-search";
import { getRdpClient, RdpError } from "@/lib/rdp/server";

export const maxDuration = 25;

const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
/** The inventory changes daily and publication rarely, so visitors share answers for a few minutes. */
const shared = "public, max-age=60, s-maxage=300, stale-while-revalidate=600";

function failure(code: string, status: number, cacheControl = headers["Cache-Control"]) {
  return Response.json(
    { error: { code } },
    { status, headers: { ...headers, "Cache-Control": cacheControl } },
  );
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const text = searchParams.get("q");
  // Only the canonical form is served, so that equivalent queries cannot each miss the cache.
  if (!text || searchParams.size !== 1 || nationalQuery(text) !== text)
    return failure("INVALID_REQUEST", 400);

  try {
    const data = await getRdpClient().searchInventory(text, request.signal);
    const settled = data.coverage.every(({ status }) => status !== "failed");
    return Response.json(
      { data },
      { headers: settled ? { ...headers, "Cache-Control": shared } : headers },
    );
  } catch (error) {
    if (request.signal.aborted) return failure("CANCELLED", 499);
    if (error instanceof RdpError && error.code === "SEARCH_UNSUPPORTED")
      return failure("UNSUPPORTED", 501);
    if (
      error instanceof RdpError &&
      (error.code === "TIMEOUT" || error.code === "QUERY_TIMEOUT" || error.status === 504)
    )
      return failure("TIMEOUT", 504);
    return failure("UNAVAILABLE", 503);
  }
}
