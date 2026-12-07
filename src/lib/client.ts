"use client";

/**
 * The server answered, and the answer was no. Kept apart from a request that
 * never arrived (no signal), because the two call for different things: one
 * is worth retrying later, the other will fail the same way every time.
 */
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Thin fetch wrapper that surfaces the API's error message. */
export async function api<T>(
  path: string,
  options?: RequestInit & { json?: unknown },
): Promise<T> {
  const { json, ...init } = options ?? {};

  const response = await fetch(path, {
    ...init,
    headers: {
      ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
    body: json !== undefined ? JSON.stringify(json) : init.body,
  });

  const text = await response.text();
  // A gateway in front of the app answers in HTML when the app is restarting
  // or the request was too big for it; that is a failed request, not a crash.
  let payload: { error?: string; details?: { path: string; message: string }[] } | null = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    throw new ApiError(`Request failed (${response.status})`, response.status);
  }

  if (!response.ok) {
    const message =
      payload?.error ??
      (payload?.details?.[0]
        ? `${payload.details[0].path}: ${payload.details[0].message}`
        : `Request failed (${response.status})`);
    throw new ApiError(message, response.status);
  }

  return payload as T;
}

export const fetcher = <T>(url: string): Promise<T> => api<T>(url);
