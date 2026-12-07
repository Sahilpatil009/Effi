import { createHash, randomUUID } from "node:crypto";
import { reportSubmissionSchema } from "@effi/shared";
import { DraftService } from "../services/drafts.js";
import type { AuthService } from "../services/auth.js";
import { CaseTransitionError } from "../services/case-transition.js";
import { SenderRateLimit } from "../services/rate-limit.js";

type TelegramMessage = {
  message_id: number;
  date: number;
  chat: { id: number; type: string };
  from?: { id: number };
  text?: string;
  photo?: Array<{ file_id: string; file_size?: number }>;
  location?: { latitude: number; longitude: number };
};

type TelegramUpdate = { update_id?: number; message?: TelegramMessage };
type PhotoRef = { url: string; publicId: string; capturedAt: string };
type ConversationState = {
  typeKey?: string;
  awaitingCategory?: boolean;
  categoryOptions?: Array<{ key: string; label: string }>;
  description?: string;
  latitude?: number;
  longitude?: number;
  photo?: PhotoRef;
  ready?: boolean;
  aiReviewPending?: boolean;
  aiReviewConfirmed?: boolean;
  aiAssessment?: Record<string, unknown> | null;
  aiDisclosurePending?: boolean;
  aiDisclosureConfirmed?: boolean;
  awaitingPhone?: boolean;
  awaitingOtp?: boolean;
  verificationPhone?: string;
};

export class TelegramBot {
  private readonly senderRateLimit = new SenderRateLimit(20, 60_000);
  constructor(
    private readonly token: string,
    private readonly drafts: DraftService,
    private readonly auth: AuthService,
    private readonly cloudName = process.env.CLOUDINARY_CLOUD_NAME ?? "",
    private readonly cloudKey = process.env.CLOUDINARY_API_KEY ?? "",
    private readonly cloudSecret = process.env.CLOUDINARY_API_SECRET ?? "",
  ) {}

  async handleUpdate(value: unknown) {
    const update = value as TelegramUpdate;
    const message = update.message;
    if (!message || message.chat.type !== "private" || !message.from) return;

    const externalId = `${message.chat.id}:${message.from.id}`;
    if (!this.senderRateLimit.allow(externalId)) return;
    const text = message.text?.trim() ?? "";
    const statusCommand = text.match(/^\/?status(?:\s+([0-9a-f-]{36}))?$/i);
    if (statusCommand) {
      if (!statusCommand[1]) {
        await this.send(message.chat.id, "Send /status followed by your Effi case or report ID.");
        return;
      }
      const result = await this.drafts.findLinkedCaseStatus("TELEGRAM", externalId, statusCommand[1]);
      if (!result) {
        await this.send(message.chat.id, "I couldn’t find that report linked to your account. Sign in and claim your Effi draft first; that links this chat to your account.");
        return;
      }
      await this.send(message.chat.id, `Your Effi case ${result.caseId} is currently ${result.status.replaceAll("_", " ")}.${result.category ? ` Category: ${result.category.replaceAll("_", " ")}.` : ""}`);
      return;
    }
    if (text === "/start") {
      await this.drafts.beginTelegramDraft(externalId);
      if (this.drafts.isAiConfigured()) {
        await this.drafts.updateTelegramDraft(externalId, { aiDisclosurePending: true });
        await this.send(message.chat.id, "Welcome to Effi. Optional AI review sends your report text and photo to Groq to suggest a summary and photo check; staff still make all decisions. Reply YES to allow that, or NO to keep your draft out of AI review.");
      } else {
        await this.send(message.chat.id, "Welcome to Effi. I’ll help you prepare a civic issue report.");
        await this.promptCategories(message.chat.id, externalId);
      }
      return;
    }
    if (text === "/help") {
      await this.send(message.chat.id, "Send the category, a short description, the issue location using Telegram’s location button, and a photo. After reviewing the report, verify your phone by SMS OTP in this private chat to submit it. Use /start to begin again.");
      return;
    }

    let draft = await this.drafts.getTelegramDraft(externalId);
    if (!draft) {
      await this.drafts.beginTelegramDraft(externalId);
      draft = await this.drafts.getTelegramDraft(externalId);
      if (draft && this.drafts.isAiConfigured()) {
        await this.drafts.updateTelegramDraft(externalId, { aiDisclosurePending: true });
        await this.send(message.chat.id, "Optional AI review sends your report text and photo to Groq to suggest a summary and photo check; staff still make all decisions. Reply YES to allow that, or NO to keep your draft out of AI review.");
        return;
      }
      if (!message.photo && !message.location && !text) {
        await this.send(message.chat.id, "I’ve started a private report draft.");
        await this.promptCategories(message.chat.id, externalId);
        return;
      }
    }
    if (!draft) return;

    const state = { ...draft.payload } as ConversationState;
    let answeredAiReview = false;
    let answeredAiDisclosure = false;
    if (text === "/cancel") {
      await this.drafts.updateTelegramDraft(externalId, {});
      await this.send(message.chat.id, "Draft cleared. Send /start when you’re ready to report an issue.");
      return;
    }
    if (state.awaitingPhone) {
      const phone = text.replace(/[\s()-]/g, "");
      if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
        await this.send(message.chat.id, "Please send your phone number in international format, such as +919876543210.");
        return;
      }
      try {
        await this.drafts.validateTelegramDraftForSubmission(externalId);
        await this.auth.requestCitizenOtp(phone);
        state.awaitingPhone = false;
        state.awaitingOtp = true;
        state.verificationPhone = phone;
        await this.drafts.updateTelegramDraft(externalId, state as Record<string, unknown>);
        await this.deleteMessage(message.chat.id, message.message_id);
        await this.send(message.chat.id, "I sent a one-time code by SMS. Reply with the 6-digit code here to submit your report. In local development, the code is printed in the API terminal. The code message will be deleted after I check it.");
      } catch (error) {
        const code = error instanceof CaseTransitionError ? error.code : "";
        if (code === "REPORT_TYPE_NOT_CONFIGURED") {
          await this.send(message.chat.id, "This category isn’t set up by the Effi admin yet. Please ask them to add this category in Admin → Routing, then send your phone number again. I haven’t sent an OTP.");
        } else if (code === "OUT_OF_JURISDICTION") {
          await this.send(message.chat.id, "That pin is outside the configured service area. Please send a location inside the service area, then send your phone number again. I haven’t sent an OTP.");
        } else {
          await this.send(message.chat.id, error instanceof Error ? error.message : "I couldn’t send a verification code. Please try again later.");
        }
      }
      return;
    }
    if (state.awaitingOtp) {
      if (/^\/resend(?:@\w+)?$/i.test(text)) {
        try {
          await this.auth.requestCitizenOtp(state.verificationPhone ?? "");
          await this.send(message.chat.id, "I sent a new one-time code by SMS. Enter the latest 6-digit code here.");
        } catch (error) {
          await this.send(message.chat.id, error instanceof Error ? error.message : "I couldn’t send a new code. Please try again later.");
        }
        return;
      }
      if (!/^\d{6}$/.test(text)) {
        await this.send(message.chat.id, "Enter the 6-digit code sent to your phone, or send /resend for a new code.");
        return;
      }
      try {
        const actor = await this.auth.verifyOtpForTelegram(state.verificationPhone ?? "", text);
        const result = await this.drafts.claimTelegramDraft({ externalId, actor });
        await this.deleteMessage(message.chat.id, message.message_id);
        state.awaitingOtp = false;
        state.verificationPhone = undefined;
        await this.send(message.chat.id, `Phone verified. Your report has been submitted as case ${result.caseId}. You can check it any time with /status ${result.caseId}.`);
      } catch (error) {
        await this.deleteMessage(message.chat.id, message.message_id);
        const code = error instanceof CaseTransitionError ? error.code : "";
        if (code && !["OTP_INVALID", "OTP_EXPIRED", "OTP_ATTEMPTS_EXCEEDED", "OTP_ALREADY_USED"].includes(code)) {
          state.awaitingOtp = false;
          state.awaitingPhone = true;
          state.verificationPhone = undefined;
          await this.drafts.updateTelegramDraft(externalId, state as Record<string, unknown>);
          const messageText = code === "REPORT_TYPE_NOT_CONFIGURED"
            ? "This category isn’t set up by the Effi admin yet. Please ask them to add it in Admin → Routing, then send your phone number again."
            : code === "OUT_OF_JURISDICTION"
              ? "That pin is outside the configured service area. Please send a location inside the service area, then send your phone number again."
              : error instanceof Error ? `${error.message} Please send your phone number again when ready.` : "I couldn’t submit this report. Please send your phone number again when ready.";
          await this.send(message.chat.id, messageText);
        } else {
          await this.send(message.chat.id, error instanceof Error ? `${error.message} You can try another code or send /resend for a new one.` : "I couldn’t verify that code. Try again or send /resend for a new one.");
        }
      }
      return;
    }
    if (state.aiDisclosurePending) {
      if (/^(yes|y)$/i.test(text)) state.aiDisclosureConfirmed = true;
      else if (/^(no|n)$/i.test(text)) state.aiDisclosureConfirmed = false;
      else {
        await this.send(message.chat.id, "Reply YES to allow optional AI review, or NO to continue without sending your report to Groq.");
        return;
      }
      state.aiDisclosurePending = false;
      answeredAiDisclosure = true;
      await this.drafts.updateTelegramDraft(externalId, state as Record<string, unknown>);
      if (state.aiDisclosureConfirmed) await this.send(message.chat.id, "AI review enabled for this draft.");
      else await this.send(message.chat.id, "Okay, I won’t send this draft to Groq.");
      await this.promptCategories(message.chat.id, externalId, state);
      return;
    }
    if (state.aiReviewPending) {
      if (/^(yes|y|correct|looks good)$/i.test(text)) {
        state.aiReviewPending = false;
        state.aiReviewConfirmed = true;
        answeredAiReview = true;
      } else if (/^(no|n|incorrect|edit)$/i.test(text)) {
        state.aiReviewPending = false;
        state.aiReviewConfirmed = false;
        state.aiAssessment = null;
        state.description = undefined;
        await this.drafts.updateTelegramDraft(externalId, state as Record<string, unknown>);
        await this.send(message.chat.id, "Okay. Please send a corrected description, and I’ll prepare the report again.");
        return;
      } else {
        await this.send(message.chat.id, "Please reply YES if the summary is accurate, or NO to correct your description.");
        return;
      }
    }
    if (message.location) {
      state.latitude = message.location.latitude;
      state.longitude = message.location.longitude;
    }
    if (message.photo?.length) {
      try {
        const photo = message.photo.reduce((largest, next) => (next.file_size ?? 0) > (largest.file_size ?? 0) ? next : largest);
        state.photo = await this.uploadPhoto(photo.file_id, new Date(message.date * 1000));
      } catch (error) {
        console.error("Telegram photo upload failed", error);
        await this.send(message.chat.id, "I couldn’t save that photo. Please try sending it again.");
        return;
      }
    }
    if (state.awaitingCategory && text && !text.startsWith("/")) {
      const choice = Number.parseInt(text, 10);
      const category = /^\d+$/.test(text) ? state.categoryOptions?.[choice - 1] : undefined;
      if (!category) {
        await this.send(message.chat.id, this.categoryMenu(state.categoryOptions ?? []));
        return;
      }
      state.typeKey = category.key;
      state.awaitingCategory = false;
      state.categoryOptions = undefined;
      await this.drafts.updateTelegramDraft(externalId, state as Record<string, unknown>);
      await this.send(message.chat.id, `Category selected: ${category.label}. Now describe the issue in a few sentences.`);
      return;
    }
    if (text && !text.startsWith("/") && !answeredAiReview && !answeredAiDisclosure) {
      if (!state.typeKey) {
        await this.promptCategories(message.chat.id, externalId, state);
        return;
      }
      state.description = text.slice(0, 5000);
    }

    await this.drafts.updateTelegramDraft(externalId, state as Record<string, unknown>);
    if (!state.typeKey) {
      await this.promptCategories(message.chat.id, externalId, state);
      return;
    }
    if (!state.description) {
      await this.send(message.chat.id, "Please send a short description of the issue.");
      return;
    }
    if (state.latitude == null || state.longitude == null) {
      await this.send(message.chat.id, "Please share the issue location using Telegram’s paperclip → Location option.");
      return;
    }
    if (!state.photo) {
      await this.send(message.chat.id, "Please attach a photo of the issue.");
      return;
    }
    if (state.ready) {
      await this.send(message.chat.id, "Your report is saved as a private draft. Account verification is needed before it can be submitted.");
      return;
    }

    const report = {
      typeKey: state.typeKey,
      description: state.description,
      latitude: state.latitude,
      longitude: state.longitude,
      evidence: { url: state.photo.url, publicId: state.photo.publicId, latitude: state.latitude, longitude: state.longitude, capturedAt: state.photo.capturedAt },
    };
    const parsed = reportSubmissionSchema.safeParse(report);
    if (!parsed.success) {
      await this.send(message.chat.id, "I still need a category, description, location, and a valid photo. Use /start to restart the draft.");
      return;
    }
    if (!state.aiReviewConfirmed) {
      const assessment = state.aiDisclosureConfirmed ? await this.drafts.interpretReport(parsed.data) : null;
      state.aiAssessment = assessment;
      state.aiReviewPending = true;
      await this.drafts.updateTelegramDraft(externalId, state as Record<string, unknown>);
      if (assessment) {
        await this.send(message.chat.id, `AI summary: ${assessment.summary}\nSuggested priority: ${assessment.recommendedPriority} (${assessment.priorityReason}).\nPhoto check: ${assessment.evidenceRelevance}, ${assessment.evidenceQuality} — ${assessment.evidenceNotes}\n\nThis is a suggestion only. Reply YES if it accurately describes your report, or NO to correct your description.`);
      } else {
        await this.send(message.chat.id, `Please review your report before continuing.\nCategory: ${parsed.data.typeKey}\nDescription: ${parsed.data.description}\nPhoto and location are attached.\n\nReply YES if this is accurate, or NO to correct your description.`);
      }
      return;
    }
    await this.drafts.updateTelegramDraft(externalId, { ...state, ...parsed.data, ready: true, awaitingPhone: true, awaitingOtp: false, aiReviewConfirmed: true, aiAssessment: state.aiAssessment });
    const candidates = await this.drafts.findTelegramDuplicateCandidates(externalId);
    const suggestions = candidates.length
      ? `Possible similar cases:\n${candidates.slice(0, 3).map((candidate, index) => `${index + 1}. ${candidate.typeKey} — ${candidate.status}, about ${candidate.distanceMeters}m away`).join("\n")}\n`
      : "I didn’t find a nearby active case in that category.\n";
    await this.send(message.chat.id, `${suggestions}\nYour report is saved as a private draft. To submit it without leaving Telegram, send your phone number in international format. I’ll send a one-time code to that phone by SMS.`);
  }

  private async promptCategories(chatId: number, externalId: string, state?: ConversationState) {
    const current = state ?? ({ ...(await this.drafts.getTelegramDraft(externalId))?.payload } as ConversationState);
    const categories = await this.drafts.getTelegramReportTypes();
    current.awaitingCategory = true;
    current.categoryOptions = categories;
    await this.drafts.updateTelegramDraft(externalId, current as Record<string, unknown>);
    await this.send(chatId, this.categoryMenu(categories));
  }

  private categoryMenu(categories: Array<{ key: string; label: string }>) {
    if (!categories.length) return "No issue categories are configured yet. Please ask the Effi admin to add categories in Admin → Routing.";
    return `Choose an issue category by replying with its number:\n${categories.map((category, index) => `${index + 1}. ${category.label}`).join("\n")}`;
  }

  private async uploadPhoto(fileId: string, capturedAt: Date): Promise<PhotoRef> {
    if (!this.cloudName || !this.cloudKey || !this.cloudSecret) throw new Error("Cloudinary credentials are not configured");
    const fileResult = await this.telegramApi<{ file_path?: string }>("getFile", { file_id: fileId });
    if (!fileResult.file_path) throw new Error("Telegram did not return a photo path");
    const fileResponse = await fetch(`https://api.telegram.org/file/bot${this.token}/${fileResult.file_path}`);
    if (!fileResponse.ok) throw new Error("Telegram photo download failed");
    const bytes = new Uint8Array(await fileResponse.arrayBuffer());
    if (bytes.byteLength > 10 * 1024 * 1024) throw new Error("Telegram photo exceeds the 10 MB limit");

    const timestamp = Math.floor(Date.now() / 1000).toString();
    const publicId = `effi/telegram/${randomUUID()}`;
    const signature = createHash("sha1").update(`public_id=${publicId}&timestamp=${timestamp}${this.cloudSecret}`).digest("hex");
    const body = new FormData();
    body.append("file", new Blob([bytes], { type: "image/jpeg" }), "evidence.jpg");
    body.append("api_key", this.cloudKey);
    body.append("public_id", publicId);
    body.append("timestamp", timestamp);
    body.append("signature", signature);
    const upload = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(this.cloudName)}/image/upload`, { method: "POST", body });
    const result = await upload.json() as { secure_url?: string; public_id?: string; error?: { message?: string } };
    if (!upload.ok || !result.secure_url || !result.public_id) throw new Error(result.error?.message ?? "Cloudinary photo upload failed");
    return { url: result.secure_url, publicId: result.public_id, capturedAt: capturedAt.toISOString() };
  }

  private async send(chatId: number, text: string) {
    await this.telegramApi("sendMessage", { chat_id: chatId, text, disable_web_page_preview: true });
  }

  private async deleteMessage(chatId: number, messageId: number) {
    await this.telegramApi("deleteMessage", { chat_id: chatId, message_id: messageId }).catch(() => undefined);
  }

  async sendText(recipient: string, text: string) {
    const chatId = Number(recipient.split(":", 1)[0]);
    if (!Number.isSafeInteger(chatId)) throw new Error("Linked Telegram chat ID is invalid");
    await this.send(chatId, text);
  }

  async registerWebhook(webhookUrl: string, secret: string) {
    const url = new URL(webhookUrl);
    if (url.protocol !== "https:") throw new Error("Telegram webhook URL must use HTTPS");
    await this.telegramApi("setWebhook", { url: url.toString(), secret_token: secret, allowed_updates: ["message"] });
  }

  private async telegramApi<T = unknown>(method: string, body: Record<string, unknown>): Promise<T> {
    const response = await fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await response.json() as { ok?: boolean; result?: T; description?: string };
    if (!response.ok || !result.ok) throw new Error(result.description ?? `Telegram ${method} failed`);
    return result.result as T;
  }
}
