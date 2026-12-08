import { apiHeaders, gameRequest } from '../platform/platform';
export async function harborApi<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const res = await gameRequest('/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...apiHeaders(), 'Content-Type': 'application/json' },
    signal,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const error = await res.json().catch(() => null);
    throw Error(error?.message ?? 'Could not reach the island. Please try again.');
  }
  return res.json() as Promise<T>;
}
