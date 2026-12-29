import "server-only";
import { Hash } from "@smithy/hash-node";
import { SignatureV4 } from "@smithy/signature-v4";
import { readRdpConfig } from "./config";
import { roleSession, type LiveDependencies } from "./live";
import { abortableSleep, readBoundedJson } from "./transport";

/** The longest waits before each retry of a throttled call. Each is shortened at random, by up to half. */
const RETRY_WAITS_MS = [250, 500, 1000, 1500, 1750];

/** Failed before anything was sent, so nothing can have changed. */
export class NotSentError extends Error {
  readonly notSent = true;
}

/** Whether Lambda turned the call away without running it. The service's own 429 ("busy") always names its `error`. */
async function throttled(response: Response) {
  if (response.status !== 429) return false;
  const body = await readBoundedJson(response.clone(), 64 * 1024).catch(() => null);
  return typeof (body as { error?: unknown } | null)?.error !== "string";
}

export function communityConfig(env: Readonly<Record<string, string | undefined>> = process.env) {
  const config = readRdpConfig(env);
  const url = env.RDP_COMMUNITY_URL ?? "";
  if (
    config.mode !== "live" ||
    !/^https:\/\/[a-z0-9]{32}\.lambda-url\.eu-west-1\.on\.aws\/community$/.test(url)
  )
    throw new Error("Invalid community endpoint");
  const roleArn = config.roleArn.replace(/-ui-vercel-(production|preview)$/, "-community-caller");
  return { ...config, roleArn, apiUrl: url };
}

export function communityTransport(
  config: ReturnType<typeof communityConfig>,
  overrides: Partial<LiveDependencies> = {},
) {
  const { deps, credentials } = roleSession(config, overrides);
  const url = new URL(config.apiUrl);
  return async (body: string) => {
    const signal = AbortSignal.timeout(25000);
    const sign = async () => {
      const signer = new SignatureV4({
        service: "lambda",
        region: config.region,
        credentials: await credentials(signal),
        sha256: Hash.bind(null, "sha256"),
      });
      return signer.sign({
        method: "POST",
        protocol: url.protocol,
        hostname: url.hostname,
        path: url.pathname,
        headers: { host: url.host, "content-type": "application/json" },
        body,
      });
    };
    const { headers } = await sign().catch(() => {
      throw new NotSentError("Couldn’t sign the community request");
    });
    for (let attempt = 0; ; attempt++) {
      const response = await deps.fetch(url.href, {
        method: "POST",
        body,
        headers,
        cache: "no-store",
        redirect: "error",
        signal,
      });
      // Only a throttled call is safe to repeat. After a 5xx or a timeout, a change may have been saved.
      if (attempt === RETRY_WAITS_MS.length || !(await throttled(response))) return response;
      try {
        await (deps.sleep ?? abortableSleep)(
          RETRY_WAITS_MS[attempt] * (1 - deps.random() / 2),
          signal,
        );
      } catch {
        return response;
      }
    }
  };
}
