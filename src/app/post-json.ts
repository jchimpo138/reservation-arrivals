/**
 * POSTs JSON to this site's /api and returns the HTTP status and the parsed reply
 * (null if the reply isn't JSON).
 * Throws if the request fails on the network.
 */
export async function postJson<T>(
  url: string,
  body: unknown,
): Promise<{ status: number; data: T | null }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, data: await response.json().catch(() => null) };
}
