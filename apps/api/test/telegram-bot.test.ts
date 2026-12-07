import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthService } from "../src/services/auth.js";
import type { DraftService } from "../src/services/drafts.js";
import { TelegramBot } from "../src/integrations/telegram.js";

afterEach(() => vi.unstubAllGlobals());

describe("Telegram phone verification and draft submission", () => {
  it("requests an OTP and claims the ready draft after successful verification", async () => {
    const externalId = "12345:67890";
    let payload: Record<string, unknown> = { ready: true, awaitingPhone: true, typeKey: "roads", aiReviewConfirmed: true };
    const drafts = {
      getTelegramDraft: vi.fn(async () => ({ id: "draft-1", payload, expiresAt: new Date(Date.now() + 60_000) })),
      updateTelegramDraft: vi.fn(async (_id: string, next: Record<string, unknown>) => { payload = next; return { id: "draft-1" }; }),
      claimTelegramDraft: vi.fn(async () => ({ caseId: "case-1", reportId: "report-1", possibleDuplicates: [] })),
    } as unknown as DraftService;
    const auth = {
      requestCitizenOtp: vi.fn(async () => ({ expiresInSeconds: 600 })),
      verifyOtpForTelegram: vi.fn(async () => ({ id: "citizen-1", role: "citizen" as const })),
    } as unknown as AuthService;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, result: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const bot = new TelegramBot("test-token", drafts, auth);
    const update = (messageId: number, text: string) => ({
      message: { message_id: messageId, date: Math.floor(Date.now() / 1000), chat: { id: 12345, type: "private" }, from: { id: 67890 }, text },
    });

    await bot.handleUpdate(update(2, "+91 98765 43210"));
    expect(auth.requestCitizenOtp).toHaveBeenCalledWith("+919876543210");
    expect(payload).toMatchObject({ awaitingOtp: true, verificationPhone: "+919876543210" });

    await bot.handleUpdate(update(3, "123456"));
    expect(auth.verifyOtpForTelegram).toHaveBeenCalledWith("+919876543210", "123456");
    expect(drafts.claimTelegramDraft).toHaveBeenCalledWith({ externalId, actor: { id: "citizen-1", role: "citizen" } });
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/deleteMessage"), expect.any(Object));
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/sendMessage"), expect.any(Object));
  });
});
