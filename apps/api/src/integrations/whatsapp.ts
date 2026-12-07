import { createHash, randomUUID } from "node:crypto";
import { reportSubmissionSchema } from "@effi/shared";
import { DraftService } from "../services/drafts.js";
import { SenderRateLimit } from "../services/rate-limit.js";

type WhatsAppMessage = {
  id: string;
  from: string;
  timestamp: string;
  type: string;
  text?: { body: string };
  image?: { id: string; mime_type?: string; sha256?: string };
  location?: { latitude: number; longitude: number; name?: string; address?: string };
};

type WhatsAppWebhook = {
  entry?: Array<{ changes?: Array<{ value?: { messages?: WhatsAppMessage[] } }> }>;
};
type PhotoRef = { url: string; publicId: string; capturedAt: string };
type ConversationState = {
  typeKey?: string;
  description?: string;
  latitude?: number;
  longitude?: number;
  photo?: PhotoRef;
  ready?: boolean;
};

export class WhatsAppBot {
  private readonly senderRateLimit = new SenderRateLimit(20, 60_000);
  constructor(
    private readonly accessToken: string,
    private readonly phoneNumberId: string,
    private readonly drafts: DraftService,
    private readonly graphVersion = process.env.WHATSAPP_GRAPH_API_VERSION || "v25.0",
    private readonly cloudName = process.env.CLOUDINARY_CLOUD_NAME ?? "",
    private readonly cloudKey = process.env.CLOUDINARY_API_KEY ?? "",
    private readonly cloudSecret = process.env.CLOUDINARY_API_SECRET ?? "",
  ) {}

  async handleUpdate(value: unknown) {
    const webhook = value as WhatsAppWebhook;
    for (const entry of webhook.entry ?? []) {
      for (const change of entry.changes ?? []) {
        for (const message of change.value?.messages ?? []) await this.handleMessage(message);
      }
    }
  }

  private async handleMessage(message: WhatsAppMessage) {
    if (!message.from) return;
    const externalId = message.from;
    if (!this.senderRateLimit.allow(externalId)) return;
    const text = message.text?.body.trim() ?? "";
    const statusCommand = text.match(/^status(?:\s+([0-9a-f-]{36}))?$/i);
    if (statusCommand) {
      if (!statusCommand[1]) {
        await this.send(externalId, "Send ‘status’ followed by your Effi case or report ID.");
        return;
      }
      const result = await this.drafts.findLinkedCaseStatus("WHATSAPP", externalId, statusCommand[1]);
      if (!result) {
        await this.send(externalId, "I couldn’t find that report linked to your account. Sign in and claim your Effi draft first; that links this chat to your account.");
        return;
      }
      await this.send(externalId, `Your Effi case ${result.caseId} is currently ${result.status.replaceAll("_", " ")}.${result.category ? ` Category: ${result.category.replaceAll("_", " ")}.` : ""}`);
      return;
    }
    if (/^(\/start|start|hi|hello)$/i.test(text)) {
      await this.drafts.beginBotDraft("WHATSAPP", externalId);
      await this.send(externalId, "Welcome to Effi. I’ll help you prepare a civic issue report. First, what is the issue category? For example: roads, waste, or streetlights.");
      return;
    }
    if (/^help$/i.test(text)) {
      await this.send(externalId, "Send the category, a short description, the issue location using WhatsApp’s location attachment, and a photo. Send ‘start’ to begin again.");
      return;
    }

    let draft = await this.drafts.getBotDraft("WHATSAPP", externalId);
    if (!draft) {
      await this.drafts.beginBotDraft("WHATSAPP", externalId);
      draft = await this.drafts.getBotDraft("WHATSAPP", externalId);
      if (!message.image && !message.location && !text) {
        await this.send(externalId, "I’ve started a private report draft. What is the issue category? For example: roads, waste, or streetlights.");
        return;
      }
    }
    if (!draft) return;

    const state = { ...draft.payload } as ConversationState;
    if (/^cancel$/i.test(text)) {
      await this.drafts.updateBotDraft("WHATSAPP", externalId, {});
      await this.send(externalId, "Draft cleared. Send ‘start’ when you’re ready to report an issue.");
      return;
    }
    if (message.location) {
      state.latitude = message.location.latitude;
      state.longitude = message.location.longitude;
    }
    if (message.image?.id) {
      try {
        state.photo = await this.uploadPhoto(message.image.id, message.timestamp, message.image.mime_type);
      } catch (error) {
        console.error("WhatsApp photo upload failed", error);
        await this.send(externalId, "I couldn’t save that photo. Please try sending it again.");
        return;
      }
    }
    if (text && !/^(\/start|start|hi|hello|help|cancel)$/i.test(text)) {
      if (!state.typeKey) state.typeKey = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_|_$/g, "").slice(0, 80);
      else state.description = text.slice(0, 5000);
    }

    await this.drafts.updateBotDraft("WHATSAPP", externalId, state as Record<string, unknown>);
    if (!state.typeKey) {
      await this.send(externalId, "What is the issue category? For example: roads, waste, or streetlights.");
      return;
    }
    if (!state.description) {
      await this.send(externalId, "Please send a short description of the issue.");
      return;
    }
    if (state.latitude == null || state.longitude == null) {
      await this.send(externalId, "Please share the issue location using WhatsApp’s attachment menu → Location.");
      return;
    }
    if (!state.photo) {
      await this.send(externalId, "Please attach a photo of the issue.");
      return;
    }
    if (state.ready) {
      await this.send(externalId, "Your report is saved as a private draft. Account verification is needed before it can be submitted.");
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
      await this.send(externalId, "I still need a category, description, location, and a valid photo. Send ‘start’ to restart the draft.");
      return;
    }
    await this.drafts.updateBotDraft("WHATSAPP", externalId, { ...parsed.data, ready: true });
    const candidates = await this.drafts.findBotDuplicateCandidates("WHATSAPP", externalId);
    const suggestions = candidates.length
      ? `Possible similar cases:\n${candidates.slice(0, 3).map((candidate, index) => `${index + 1}. ${candidate.typeKey} — ${candidate.status}, about ${candidate.distanceMeters}m away`).join("\n")}\n`
      : "I didn’t find a nearby active case in that category.\n";
    await this.send(externalId, `${suggestions}\nYour report is saved as a private draft. Account verification is required before final submission.`);
  }

  private async uploadPhoto(mediaId: string, timestamp: string, mimeType = "image/jpeg"): Promise<PhotoRef> {
    if (!this.cloudName || !this.cloudKey || !this.cloudSecret) throw new Error("Cloudinary credentials are not configured");
    const meta = await this.graphRequest<{ url?: string; mime_type?: string; file_size?: number }>(mediaId, "GET");
    if (!meta.url) throw new Error("Meta did not return a media URL");
    if (meta.file_size && meta.file_size > 10 * 1024 * 1024) throw new Error("WhatsApp image exceeds the 10 MB limit");
    const media = await fetch(meta.url, { headers: { authorization: `Bearer ${this.accessToken}` } });
    if (!media.ok) throw new Error("WhatsApp media download failed");
    const bytes = new Uint8Array(await media.arrayBuffer());
    if (bytes.byteLength > 10 * 1024 * 1024) throw new Error("WhatsApp image exceeds the 10 MB limit");

    const timestampSeconds = Math.floor(Date.now() / 1000).toString();
    const publicId = `effi-whatsapp-${randomUUID()}`;
    const signature = createHash("sha1").update(`public_id=${publicId}&timestamp=${timestampSeconds}${this.cloudSecret}`).digest("hex");
    const body = new FormData();
    body.append("file", new Blob([bytes], { type: meta.mime_type ?? mimeType }), "evidence.jpg");
    body.append("api_key", this.cloudKey);
    body.append("public_id", publicId);
    body.append("timestamp", timestampSeconds);
    body.append("signature", signature);
    const upload = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(this.cloudName)}/image/upload`, { method: "POST", body });
    const result = await upload.json() as { secure_url?: string; public_id?: string; error?: { message?: string } };
    if (!upload.ok || !result.secure_url || !result.public_id) throw new Error(result.error?.message ?? "Cloudinary photo upload failed");
    const capturedAt = new Date(Number(timestamp) * 1000);
    if (!Number.isFinite(capturedAt.getTime())) throw new Error("WhatsApp message timestamp is invalid");
    return { url: result.secure_url, publicId: result.public_id, capturedAt: capturedAt.toISOString() };
  }

  private async send(to: string, text: string) {
    await this.graphRequest(this.phoneNumberId + "/messages", "POST", {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "text",
      text: { body: text, preview_url: false },
    });
  }

  async sendText(recipient: string, text: string) {
    await this.send(recipient, text);
  }

  private async graphRequest<T = unknown>(path: string, method: "GET" | "POST", body?: Record<string, unknown>): Promise<T> {
    const response = await fetch(`https://graph.facebook.com/${this.graphVersion}/${path}`, {
      method,
      headers: { authorization: `Bearer ${this.accessToken}`, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const result = await response.json() as { error?: { message?: string }; [key: string]: unknown };
    if (!response.ok) throw new Error(result.error?.message ?? "WhatsApp Graph API request failed");
    return result as T;
  }
}
