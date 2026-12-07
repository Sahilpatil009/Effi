export type EffiSession = {
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: string;
  expiresInSeconds: number;
  user: { id: string; phone: string; name: string | null; role: string };
};

export function roleHomePath(role: string) {
  switch (role.toLowerCase()) {
    case "admin": return "/admin";
    case "officer":
    case "supervisor": return "/officer/cases";
    case "ward_admin": return "/ward";
    case "worker": return "/worker";
    default: return "/my-reports";
  }
}

const sessionKey = "effi-session";
const apiBase = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api/v1").replace(/\/$/, "");

export function readSession(): EffiSession | null {
  if (typeof window === "undefined") return null;
  try {
    const value = sessionStorage.getItem(sessionKey);
    return value ? (JSON.parse(value) as EffiSession) : null;
  } catch {
    return null;
  }
}

export function saveSession(session: EffiSession) {
  sessionStorage.setItem(sessionKey, JSON.stringify(session));
}

export function clearSession() {
  if (typeof window !== "undefined") sessionStorage.removeItem(sessionKey);
}

async function parseResponse<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => ({}))) as {
    data?: T;
    error?: { message?: string };
  };
  if (!response.ok) throw new Error(body.error?.message ?? `Request failed (${response.status})`);
  return body.data as T;
}

export async function publicApi<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${apiBase}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...init.headers },
    cache: "no-store",
  });
  return parseResponse<T>(response);
}

export async function authenticatedApi<T>(path: string, init: RequestInit = {}): Promise<T> {
  const session = readSession();
  if (!session) throw new Error("Please sign in to continue.");

  const requestHeaders = (token: string) => {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${token}`);
    return headers;
  };
  let response = await fetch(`${apiBase}${path}`, {
    ...init,
    headers: requestHeaders(session.accessToken),
    cache: "no-store",
  });

  if (response.status === 401) {
    try {
      const refreshed = await publicApi<EffiSession>("/auth/refresh", {
        method: "POST",
        body: JSON.stringify({ refreshToken: session.refreshToken }),
      });
      saveSession(refreshed);
      response = await fetch(`${apiBase}${path}`, {
        ...init,
        headers: requestHeaders(refreshed.accessToken),
        cache: "no-store",
      });
    } catch {
      clearSession();
      throw new Error("Your session expired. Please sign in again.");
    }
  }

  return parseResponse<T>(response);
}

export async function signOut() {
  const session = readSession();
  clearSession();
  if (!session) return;
  await publicApi("/auth/logout", {
    method: "POST",
    body: JSON.stringify({ refreshToken: session.refreshToken }),
  }).catch(() => undefined);
}
