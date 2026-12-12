import "server-only";
import { Hash } from "@smithy/hash-node";
import { SignatureV4 } from "@smithy/signature-v4";
import { readRdpConfig } from "./config";
import { roleSession, type LiveDependencies } from "./live";

export function communityConfig(env: Readonly<Record<string, string | undefined>> = process.env) {
  const config = readRdpConfig(env);
  const url = env.RDP_COMMUNITY_URL ?? "";
  if (
    config.mode !== "live" ||
    !/^https:\/\/[a-z0-9]{26}\.lambda-url\.eu-west-1\.on\.aws\/community$/.test(url)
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
    const signer = new SignatureV4({
      service: "lambda",
      region: config.region,
      credentials: await credentials(signal),
      sha256: Hash.bind(null, "sha256"),
    });
    const signed = await signer.sign({
      method: "POST",
      protocol: url.protocol,
      hostname: url.hostname,
      path: url.pathname,
      headers: { host: url.host, "content-type": "application/json" },
      body,
    });
    return deps.fetch(url.href, {
      method: "POST",
      body,
      headers: signed.headers,
      cache: "no-store",
      redirect: "error",
      signal,
    });
  };
}
