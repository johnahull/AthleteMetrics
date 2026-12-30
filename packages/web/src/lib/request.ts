/**
 * JSON request for the lib/*-api.ts clients. The CSRF token is added by the global fetch wrapper (csrf-fetch.ts).
 * Rejects with the server's `message` (or `fallback`) and the HTTP `status`.
 */
export async function request<T>(url: string, { fallback = "Request failed", ...init }: RequestInit & { fallback?: string } = {}): Promise<T> {
  const response = await fetch(url, {
    credentials: "include",
    ...init,
    // A FormData body sets its own multipart content type (with the boundary)
    headers: typeof init.body === "string" ? { "Content-Type": "application/json" } : undefined,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw Object.assign(new Error(error.message || fallback), { status: response.status });
  }
  return response.status === 204 ? (undefined as T) : response.json();
}
