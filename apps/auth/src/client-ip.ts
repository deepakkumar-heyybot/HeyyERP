/**
 * Where the visitor's address comes from, for the sign-in rate limit.
 *
 * Without it every visitor shares one limit. The library reads x-forwarded-for, which behind two
 * proxies (the host's and ours) holds a chain it will not trust. Railway puts the visitor alone in
 * x-real-ip. A header is trusted only where a proxy is known to set it, because a visitor who
 * reaches the service directly could write any value and dodge the limit.
 */
export function ipAddressOptions(env: Record<string, string | undefined>) {
  const header = env.AUTH_IP_HEADER ?? (env.RAILWAY_ENVIRONMENT ? "x-real-ip" : undefined);
  return header ? { ipAddressHeaders: [header] } : undefined;
}
