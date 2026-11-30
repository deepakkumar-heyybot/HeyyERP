/** Which visitor does a sign-in attempt count against? (rate limit) */
import { describe, expect, it } from "vitest";
import { getIP } from "../node_modules/@better-auth/core/dist/utils/ip.mjs";
import { ipAddressOptions } from "../src/client-ip.js";

// behind Railway and the web proxy: a chain in x-forwarded-for, the visitor alone in x-real-ip
const proxied = new Headers({ "x-forwarded-for": "203.0.113.7, 198.51.100.2, 10.0.0.9", "x-real-ip": "203.0.113.7" });
const ipFor = (env: Record<string, string>) => getIP(proxied, { advanced: { ipAddress: ipAddressOptions(env) } });

describe("the visitor's address", () => {
  it("on Railway is read from x-real-ip, so each visitor has a limit of their own", () => {
    expect(ipFor({ RAILWAY_ENVIRONMENT: "development" })).toBe("203.0.113.7");
  });

  it("can name the header of another host", () => {
    expect(getIP(new Headers({ "cf-connecting-ip": "203.0.113.9" }),
      { advanced: { ipAddress: ipAddressOptions({ AUTH_IP_HEADER: "cf-connecting-ip" }) } })).toBe("203.0.113.9");
  });

  it("elsewhere trusts no extra header, because a visitor could write it", () => {
    expect(ipAddressOptions({})).toBeUndefined();
    // (under test the library answers 127.0.0.1 when it finds no address; in production, none)
    expect(ipFor({})).not.toBe("203.0.113.7");
  });
});
