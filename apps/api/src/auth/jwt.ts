import { createHmac, timingSafeEqual } from "node:crypto";
import { roleSchema, type Role } from "@effi/shared";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";

const claimsSchema = z.object({
  sub: z.string().uuid(),
  role: roleSchema,
  exp: z.number().int().positive(),
});

export type AuthClaims = { id: string; role: Role };

function secretFromEnv() {
  const secret = process.env.JWT_ACCESS_SECRET;
  if (!secret || Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("JWT_ACCESS_SECRET must contain at least 32 bytes");
  }
  return secret;
}

export function signAccessToken(userId: string, role: Role, nowSeconds = Math.floor(Date.now() / 1000), lifetimeSeconds = 15 * 60) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ sub: userId, role, exp: nowSeconds + lifetimeSeconds })).toString("base64url");
  const body = `${header}.${payload}`;
  const signature = createHmac("sha256", secretFromEnv()).update(body).digest("base64url");
  return `${body}.${signature}`;
}

export function verifyAccessToken(token: string, nowSeconds = Math.floor(Date.now() / 1000)): AuthClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  try {
    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as { alg?: string };
    if (header.alg !== "HS256") return null;
    const expected = createHmac("sha256", secretFromEnv()).update(`${parts[0]}.${parts[1]}`).digest();
    const supplied = Buffer.from(parts[2], "base64url");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;

    const claims = claimsSchema.safeParse(JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")));
    if (!claims.success || claims.data.exp <= nowSeconds) return null;
    return { id: claims.data.sub, role: claims.data.role };
  } catch {
    return null;
  }
}

export function requireAuth(request: Request, response: Response, next: NextFunction) {
  const value = request.header("authorization");
  const match = value?.match(/^Bearer\s+([A-Za-z0-9_.-]+)$/i);
  const claims = match ? verifyAccessToken(match[1]) : null;
  if (!claims) {
    response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "A valid access token is required" } });
    return;
  }
  response.locals.auth = claims;
  next();
}
