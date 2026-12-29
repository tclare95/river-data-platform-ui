// @vitest-environment node
import { expect, it, vi } from "vitest";
import { communityConfig, communityTransport } from "@/lib/rdp/community";
const env = {
  VERCEL_ENV: "preview",
  RDP_DATA_MODE: "live",
  RDP_AWS_REGION: "eu-west-1",
  RDP_ROLE_ARN: "arn:aws:iam::123456789012:role/river-data-platform-staging-ui-vercel-preview",
  RDP_READ_API_URL: "https://abc.execute-api.eu-west-1.amazonaws.com/staging",
  RDP_COMMUNITY_URL:
    "https://abcdefghijklmnopqrstuvwxyz123456.lambda-url.eu-west-1.on.aws/community",
};
it("uses the stage caller and signs the exact community body", async () => {
  const config = communityConfig(env);
  expect(config.roleArn).toBe(
    "arn:aws:iam::123456789012:role/river-data-platform-staging-community-caller",
  );
  const fetch = vi.fn(async () => new Response());
  const post = communityTransport(config, {
    getToken: async () => "token",
    assumeRole: async () => ({
      accessKeyId: "test",
      secretAccessKey: "fixture",
      sessionToken: "session",
      expiration: new Date(Date.now() + 900000),
    }),
    fetch,
  });
  const body = JSON.stringify({ subject: "user_test", action: "list", key: "", verified: false });
  await post(body);
  expect(fetch).toHaveBeenCalledWith(
    env.RDP_COMMUNITY_URL,
    expect.objectContaining({
      method: "POST",
      body,
      redirect: "error",
      cache: "no-store",
      headers: expect.objectContaining({
        authorization: expect.stringContaining("/eu-west-1/lambda/aws4_request"),
        "x-amz-security-token": "session",
      }),
    }),
  );
});
it("rejects mixed stages and unrelated endpoints", () => {
  expect(() => communityConfig({ ...env, VERCEL_ENV: "production" })).toThrow();
  expect(() => communityConfig({ ...env, RDP_COMMUNITY_URL: env.RDP_READ_API_URL })).toThrow();
});

/** Lambda's answer when it turns a call away without running it. */
const throttle = () =>
  Response.json({ Reason: "ReservedFunctionConcurrentInvocationLimitExceeded" }, { status: 429 });
function transport(fetch: () => Promise<Response>, overrides = {}) {
  const sleep = vi.fn(async (ms: number, signal: AbortSignal) => void [ms, signal]);
  const post = communityTransport(communityConfig(env), {
    getToken: async () => "token",
    assumeRole: async () => ({
      accessKeyId: "test",
      secretAccessKey: "fixture",
      sessionToken: "session",
      expiration: new Date(Date.now() + 900000),
    }),
    fetch,
    sleep,
    random: () => 0,
    ...overrides,
  });
  return { post, waits: () => sleep.mock.calls.map(([ms]) => ms) };
}

it.each([throttle, () => new Response("Rate exceeded", { status: 429 })])(
  "repeats a throttled call until it runs",
  async (busy) => {
    const fetch = vi
      .fn()
      .mockImplementationOnce(async () => busy())
      .mockImplementationOnce(async () => busy())
      .mockImplementation(async () => Response.json({ ok: true }));
    const { post, waits } = transport(fetch, { random: () => 0.5 });
    expect(await (await post("{}")).json()).toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(waits()).toEqual([187.5, 375]);
  },
);

it("stops after about 5 seconds of waits and returns the throttled answer", async () => {
  const fetch = vi.fn(async () => throttle());
  const { post, waits } = transport(fetch);
  const response = await post("{}");
  expect(response.status).toBe(429);
  expect(await response.json()).toHaveProperty("Reason");
  expect(waits().reduce((sum, ms) => sum + ms)).toBe(5000);
  expect(fetch).toHaveBeenCalledTimes(6);
});

it.each([
  [429, { error: "busy" }],
  [409, { error: "conflict" }],
  [500, {}],
  [502, {}],
  [503, { error: "unavailable" }],
])("never repeats the service's own %s", async (status, body) => {
  const fetch = vi.fn(async () => Response.json(body, { status }));
  const { post } = transport(fetch);
  const response = await post("{}");
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual(body);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("never repeats a call whose answer was lost", async () => {
  const fetch = vi.fn(async () => Promise.reject(new Error("timeout")));
  const failed = transport(fetch).post("{}");
  await expect(failed).rejects.not.toHaveProperty("notSent");
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("says when nothing was sent", async () => {
  const fetch = vi.fn();
  const assumeRole = () => Promise.reject(new Error("arn:aws:private-detail"));
  const error = await transport(fetch, { assumeRole })
    .post("{}")
    .catch((e) => e);
  expect(error).toHaveProperty("notSent", true);
  expect(String(error)).not.toContain("private-detail");
  expect(fetch).not.toHaveBeenCalled();
});
