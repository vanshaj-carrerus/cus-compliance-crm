/**
 * LOCAL DEVELOPMENT ONLY sign-in shortcut (email + password, no email code).
 *
 * Safety rules — all must hold for the bypass to work:
 *  1. NODE_ENV === "development" (only true under `next dev`; `next build` /
 *     `next start` / Vercel are always "production").
 *  2. Not running on Vercel.
 *  3. The request itself is addressed to localhost / 127.0.0.1 / ::1.
 *
 * The dev accounts are never stored in MongoDB — they are resolved in memory
 * — so using them cannot create or change anything in the hosted database.
 */
import type { UserRole } from "./roles";
import { defaultFeaturesForRole, type CrmFeature } from "./features";

export type DevAccount = {
  id: string; // valid 24-hex ObjectId so id-based code paths keep working
  email: string;
  password: string;
  name: string;
  role: UserRole;
};

export const DEV_ACCOUNTS: readonly DevAccount[] = [
  {
    id: "d00000000000000000000001",
    email: "admin@localhost.dev",
    password: "admin123",
    name: "Dev Admin",
    role: "compliance_admin",
  },
  {
    id: "d00000000000000000000002",
    email: "user@localhost.dev",
    password: "user123",
    name: "Dev User",
    role: "compliance_user",
  },
];

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** Build-level switch (also safe to call from client code). */
export function isDevAuthBuild(): boolean {
  return process.env.NODE_ENV === "development" && !process.env.VERCEL;
}

function hostnameOf(req: Request): string {
  const host = (req.headers.get("host") || "").toLowerCase();
  // strip port, keep bracketed IPv6 intact
  return host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0];
}

/** True only for `next dev` requests that were addressed to localhost. */
export function isDevAuthEnabled(req: Request): boolean {
  return isDevAuthBuild() && LOCAL_HOSTS.has(hostnameOf(req));
}

export function findDevAccountByCredentials(
  email: string,
  password: string
): DevAccount | null {
  const e = String(email || "").trim().toLowerCase();
  return (
    DEV_ACCOUNTS.find((a) => a.email === e && a.password === password) ?? null
  );
}

export function findDevAccountById(id: string): DevAccount | null {
  return DEV_ACCOUNTS.find((a) => a.id === id) ?? null;
}

export function devAccountFeatures(a: DevAccount): CrmFeature[] {
  return defaultFeaturesForRole(a.role);
}
