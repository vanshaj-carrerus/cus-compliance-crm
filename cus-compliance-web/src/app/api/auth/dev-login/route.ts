import { NextResponse } from "next/server";
import {
  clearAuthCookies,
  setSessionCookie,
  signSessionToken,
} from "@/lib/auth";
import {
  devAccountFeatures,
  findDevAccountByCredentials,
  isDevAuthEnabled,
} from "@/lib/dev-auth";

/**
 * LOCAL DEV ONLY: email + password sign-in with no email verification.
 * Returns 404 everywhere except `next dev` on localhost, so it does not
 * exist on the hosted site. Never touches MongoDB.
 */
export async function POST(request: Request) {
  if (!isDevAuthEnabled(request)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    email?: string;
    password?: string;
  };
  const account = findDevAccountByCredentials(
    body.email || "",
    String(body.password || "")
  );
  if (!account) {
    return NextResponse.json(
      { error: "Invalid dev email or password" },
      { status: 401 }
    );
  }

  const features = devAccountFeatures(account);
  const sessionToken = await signSessionToken({
    sub: account.id,
    email: account.email,
    role: account.role,
    features,
  });

  const res = NextResponse.json({
    message: "Signed in (dev)",
    user: {
      email: account.email,
      name: account.name,
      role: account.role,
      features,
    },
  });
  clearAuthCookies(res);
  setSessionCookie(res, sessionToken);
  return res;
}
