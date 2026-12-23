/**
 * Runs a browser request that ends when `parent` aborts or `ms` passes. Only a superseded request leaves `parent`
 * aborted, so callers can tell the two apart. Avoids AbortSignal.any and AbortSignal.timeout, which some supported
 * browsers lack.
 */
export async function withTimeout<T>(
  parent: AbortSignal,
  ms: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  const cancel = () => {
    clearTimeout(timer);
    controller.abort();
  };
  if (parent.aborted) cancel();
  else parent.addEventListener("abort", cancel, { once: true });
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
    parent.removeEventListener("abort", cancel);
  }
}
