/**
 * A bearer token slot, in memory only.
 *
 * The app has no login any more: its data is public, so nothing sets this in
 * normal use. It stays because the dormant copilot client
 * (`copilot/useCopilot.ts`) sends a bearer token, and the copilot will need its
 * own access control before it is switched back on: unlike the data API, every
 * question it answers costs money.
 */
let accessToken: string | null = null;

export function getAccessToken(): string | null {
  return accessToken;
}

export function setAccessToken(token: string | null): void {
  accessToken = token;
}
