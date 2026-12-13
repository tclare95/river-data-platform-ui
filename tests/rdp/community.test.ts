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
