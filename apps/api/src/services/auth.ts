import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { Role } from "@effi/shared";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { signAccessToken } from "../auth/jwt.js";
import { CaseTransitionError } from "./case-transition.js";

const OTP_TTL_MS = 10 * 60_000;
const OTP_MAX_ATTEMPTS = 5;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60_000;
const accessTokenLifetimeSeconds = 15 * 60;

function secret() {
  const value = process.env.JWT_ACCESS_SECRET;
  if (!value || Buffer.byteLength(value, "utf8") < 32) throw new Error("JWT_ACCESS_SECRET must contain at least 32 bytes");
  return value;
}

function otpDigest(phone: string, code: string) {
  return createHmac("sha256", secret()).update(`${phone}:${code}`).digest("hex");
}

function tokenDigest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function constantTimeHexMatch(left: string, right: string) {
  const a = Buffer.from(left, "hex"), b = Buffer.from(right, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

function publicRole(role: string): Role {
  return role.toLowerCase() as Role;
}

type TwilioVerifyConfig = { accountSid: string; authToken: string; serviceSid: string };

export class AuthService {
  constructor(private readonly client: PrismaClient) {}

  async requestOtp(phone: string) {
    const now = new Date();
    const requestsInWindow = await this.client.otpChallenge.count({
      where: { phone, createdAt: { gte: new Date(now.getTime() - 15 * 60_000) } },
    });
    if (requestsInWindow >= 3) throw new CaseTransitionError(429, "OTP_RATE_LIMITED", "Too many codes requested for this number; try again later");

    const twilio = this.twilioConfig();
    const expiresAt = new Date(now.getTime() + OTP_TTL_MS);
    if (twilio) {
      await this.startTwilioVerification(twilio, phone);
      await this.client.otpChallenge.create({ data: { phone, provider: "twilio", expiresAt } });
      return { expiresInSeconds: OTP_TTL_MS / 1000 };
    }

    if (process.env.NODE_ENV === "production" || process.env.OTP_DEV_MODE !== "true") {
      throw new CaseTransitionError(503, "OTP_PROVIDER_NOT_CONFIGURED", "Phone verification is not configured");
    }
    const code = randomInt(100_000, 1_000_000).toString();
    await this.client.otpChallenge.create({ data: { phone, provider: "development", codeHash: otpDigest(phone, code), expiresAt } });
    console.info("Effi development OTP", { phoneEnding: phone.slice(-4), code });
    return { expiresInSeconds: OTP_TTL_MS / 1000 };
  }

  async requestCitizenOtp(phone: string) {
    const account = await this.client.user.findUnique({ where: { phone }, select: { role: true } });
    if (account && account.role !== "CITIZEN") throw new CaseTransitionError(403, "CITIZEN_REQUIRED", "Only citizen accounts can submit a Telegram report");
    return this.requestOtp(phone);
  }

  async verifyOtp(phone: string, code: string) {
    const user = await this.verifyOtpAccount(phone, code, true);
    const refreshToken = randomBytes(48).toString("base64url");
    const expiresAt = new Date(Date.now() + REFRESH_TTL_MS);
    await this.client.refreshSession.create({ data: { userId: user.id, tokenHash: tokenDigest(refreshToken), expiresAt } });
    return this.sessionResponse(user, refreshToken, expiresAt);
  }

  async verifyOtpForTelegram(phone: string, code: string) {
    const user = await this.verifyOtpAccount(phone, code, false);
    if (user.role !== "CITIZEN") throw new CaseTransitionError(403, "CITIZEN_REQUIRED", "This phone is not registered as a citizen account");
    return { id: user.id, role: "citizen" as const };
  }

  private async verifyOtpAccount(phone: string, code: string, allowBootstrapAdmin: boolean) {
    const now = new Date();
    const challenge = await this.client.otpChallenge.findFirst({
      where: { phone, consumedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: "desc" },
    });
    if (!challenge) throw new CaseTransitionError(401, "OTP_INVALID", "The code is invalid or expired");
    const attempt = await this.client.otpChallenge.updateMany({
      where: { id: challenge.id, consumedAt: null, attemptCount: { lt: OTP_MAX_ATTEMPTS } },
      data: { attemptCount: { increment: 1 } },
    });
    if (!attempt.count) throw new CaseTransitionError(429, "OTP_ATTEMPTS_EXCEEDED", "Too many incorrect codes; request a new code");

    let approved = false;
    if (challenge.provider === "twilio") {
      const config = this.twilioConfig();
      if (!config) throw new CaseTransitionError(503, "OTP_PROVIDER_NOT_CONFIGURED", "Phone verification is not configured");
      approved = await this.checkTwilioVerification(config, phone, code);
    } else if (challenge.provider === "development" && challenge.codeHash) {
      approved = constantTimeHexMatch(otpDigest(phone, code), challenge.codeHash);
    }
    if (!approved) throw new CaseTransitionError(401, "OTP_INVALID", "The code is invalid or expired");

    return this.client.$transaction(async (tx) => {
      const consumed = await tx.otpChallenge.updateMany({ where: { id: challenge.id, consumedAt: null }, data: { consumedAt: new Date() } });
      if (!consumed.count) throw new CaseTransitionError(409, "OTP_ALREADY_USED", "This code has already been used");
      const isBootstrapAdmin = allowBootstrapAdmin && process.env.BOOTSTRAP_ADMIN_PHONE?.trim() === phone;
      const account = await tx.user.upsert({
        where: { phone },
        create: { phone, ...(isBootstrapAdmin ? { role: "ADMIN" as const } : {}) },
        update: isBootstrapAdmin ? { role: "ADMIN" } : {},
      });
      return account;
    });
  }

  async refresh(refreshToken: string) {
    const oldHash = tokenDigest(refreshToken);
    const session = await this.client.refreshSession.findUnique({ where: { tokenHash: oldHash }, include: { user: true } });
    if (!session || session.revokedAt || session.expiresAt <= new Date()) throw new CaseTransitionError(401, "REFRESH_TOKEN_INVALID", "Refresh token is invalid or expired");
    const nextToken = randomBytes(48).toString("base64url");
    const nextExpires = new Date(Date.now() + REFRESH_TTL_MS);
    await this.client.$transaction(async (tx) => {
      const revoked = await tx.refreshSession.updateMany({ where: { id: session.id, revokedAt: null, expiresAt: { gt: new Date() } }, data: { revokedAt: new Date() } });
      if (!revoked.count) throw new CaseTransitionError(401, "REFRESH_TOKEN_INVALID", "Refresh token is invalid or expired");
      await tx.refreshSession.create({ data: { userId: session.userId, tokenHash: tokenDigest(nextToken), expiresAt: nextExpires } });
    });
    return this.sessionResponse(session.user, nextToken, nextExpires);
  }

  async logout(refreshToken: string) {
    await this.client.refreshSession.updateMany({ where: { tokenHash: tokenDigest(refreshToken), revokedAt: null }, data: { revokedAt: new Date() } });
    return { loggedOut: true };
  }

  getProfile(userId: string) {
    return this.client.user.findUnique({ where: { id: userId }, select: { id: true, phone: true, name: true, role: true, language: true, createdAt: true } });
  }

  updateProfile(userId: string, input: { name?: string }) {
    return this.client.user.update({ where: { id: userId }, data: input, select: { id: true, phone: true, name: true, role: true, language: true, createdAt: true } });
  }

  private sessionResponse(user: { id: string; phone: string; name: string | null; role: string }, refreshToken: string, refreshExpiresAt: Date) {
    return {
      accessToken: signAccessToken(user.id, publicRole(user.role)),
      tokenType: "Bearer" as const,
      expiresInSeconds: accessTokenLifetimeSeconds,
      refreshToken,
      refreshExpiresAt,
      user: { id: user.id, phone: user.phone, name: user.name, role: publicRole(user.role) },
    };
  }

  private twilioConfig(): TwilioVerifyConfig | null {
    const values = [process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN, process.env.TWILIO_VERIFY_SERVICE_SID];
    if (values.some(Boolean) && values.some((value) => !value)) throw new CaseTransitionError(503, "OTP_PROVIDER_MISCONFIGURED", "Configure all three Twilio Verify settings together");
    if (!values.every(Boolean)) return null;
    return { accountSid: values[0]!, authToken: values[1]!, serviceSid: values[2]! };
  }

  private async startTwilioVerification(config: TwilioVerifyConfig, phone: string) {
    const body = new URLSearchParams({ To: phone, Channel: "sms" });
    const result = await this.twilioRequest(config, "Verifications", body);
    if (result.status !== "pending") throw new CaseTransitionError(503, "OTP_DELIVERY_FAILED", "The verification provider could not send a code");
  }

  private async checkTwilioVerification(config: TwilioVerifyConfig, phone: string, code: string) {
    const body = new URLSearchParams({ To: phone, Code: code });
    const result = await this.twilioRequest(config, "VerificationCheck", body);
    return result.status === "approved";
  }

  private async twilioRequest(config: TwilioVerifyConfig, resource: "Verifications" | "VerificationCheck", body: URLSearchParams) {
    const credentials = Buffer.from(`${config.accountSid}:${config.authToken}`).toString("base64");
    const response = await fetch(`https://verify.twilio.com/v2/Services/${encodeURIComponent(config.serviceSid)}/${resource}`, {
      method: "POST",
      headers: { authorization: `Basic ${credentials}`, "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    const result = await response.json() as { status?: string; message?: string };
    if (!response.ok) {
      console.error("Twilio Verify request failed", { status: response.status, message: result.message });
      throw new CaseTransitionError(503, "OTP_PROVIDER_ERROR", "Phone verification is temporarily unavailable");
    }
    return result;
  }
}
