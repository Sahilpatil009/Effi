import { config as loadEnv } from "dotenv";
import { resolve } from "node:path";
loadEnv({ path: resolve(process.cwd(), ".env") });
loadEnv({ path: resolve(process.cwd(), "../../.env") });
import { createApiApp } from "./app.js";
import { createPrismaClient, PrismaCaseStore } from "./db/prisma.js";
import { CaseTransitionService } from "./services/case-transition.js";
import { DraftService } from "./services/drafts.js";
import { TelegramBot } from "./integrations/telegram.js";
import { WhatsAppBot } from "./integrations/whatsapp.js";
import { NotificationService } from "./services/notifications.js";
import { RoutingService } from "./services/routing.js";
import { SlaEscalationService } from "./services/sla-escalation.js";
import { AuthService } from "./services/auth.js";
import { CitizenReportReadService } from "./services/citizen-reports.js";
import { OfficerCaseService } from "./services/officer-cases.js";
import { AiService } from "./services/ai.js";
import { WardAdminService } from "./services/ward-admin.js";
import { WorkerCaseService } from "./services/worker-cases.js";

const port = Number(process.env.API_PORT ?? 4000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("API_PORT must be a valid TCP port number");
}
if (!process.env.JWT_ACCESS_SECRET || Buffer.byteLength(process.env.JWT_ACCESS_SECRET) < 32) {
  throw new Error("JWT_ACCESS_SECRET must contain at least 32 bytes");
}

const prisma = createPrismaClient();
const auth = new AuthService(prisma);
const citizenReports = new CitizenReportReadService(prisma);
const routing = new RoutingService(prisma);
const ai = new AiService();
const drafts = new DraftService(prisma, 48, routing, ai);
const cases = new CaseTransitionService(new PrismaCaseStore(prisma));
const officerCases = new OfficerCaseService(prisma, cases);
const wardAdminService = new WardAdminService(prisma);
const workerCaseService = new WorkerCaseService(prisma);
const slaEscalation = new SlaEscalationService(prisma);
const telegramToken = process.env.TELEGRAM_BOT_TOKEN;
const telegramWebhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
if (Boolean(telegramToken) !== Boolean(telegramWebhookSecret)) {
  throw new Error("TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET must be configured together");
}
const telegramBot = telegramToken && telegramWebhookSecret ? new TelegramBot(telegramToken, drafts, auth) : undefined;
const whatsappEnv = [process.env.WHATSAPP_ACCESS_TOKEN, process.env.WHATSAPP_PHONE_NUMBER_ID, process.env.WHATSAPP_VERIFY_TOKEN, process.env.META_APP_SECRET];
if (whatsappEnv.some(Boolean) && whatsappEnv.some((value) => !value)) {
  throw new Error("WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_VERIFY_TOKEN, and META_APP_SECRET must be configured together");
}
const whatsappBot = whatsappEnv.every(Boolean)
  ? new WhatsAppBot(process.env.WHATSAPP_ACCESS_TOKEN!, process.env.WHATSAPP_PHONE_NUMBER_ID!, drafts)
  : undefined;
const notifications = new NotificationService(prisma, telegramBot, whatsappBot);
const app = createApiApp({
  caseService: cases,
  draftService: drafts,
  telegramBot,
  telegramWebhookSecret,
  whatsappBot,
  whatsappVerifyToken: process.env.WHATSAPP_VERIFY_TOKEN,
  metaAppSecret: process.env.META_APP_SECRET,
  notifyCaseStatus: (caseId, status, detail) => notifications.caseStatusChanged(caseId, status, detail),
  notifyReportLinked: (caseId) => notifications.reportLinked(caseId),
  routingService: routing,
  authService: auth,
  citizenReportService: citizenReports,
  officerCaseService: officerCases,
  aiService: ai,
  wardAdminService,
  workerCaseService,
  slaEscalationService: slaEscalation,
});
const server = app.listen(port, () => console.info(`Effi API listening on http://localhost:${port}`));

if (telegramBot && telegramWebhookSecret && process.env.TELEGRAM_WEBHOOK_URL) {
  const endpoint = `${process.env.TELEGRAM_WEBHOOK_URL.replace(/\/$/, "")}/api/v1/integrations/telegram/webhook`;
  void telegramBot.registerWebhook(endpoint, telegramWebhookSecret)
    .then(() => console.info("Telegram webhook registered"))
    .catch((error: unknown) => console.error("Telegram webhook registration failed", error));
}

void drafts.expireDue().then((count) => {
  if (count > 0) console.info(`Expired ${count} Effi report draft(s)`);
}).catch((error: unknown) => console.error("Draft expiry job failed", error));

const expiryTimer = setInterval(() => {
  void drafts.expireDue().then((count) => {
    if (count > 0) console.info(`Expired ${count} Effi report draft(s)`);
  }).catch((error: unknown) => console.error("Draft expiry job failed", error));
}, 60_000);
expiryTimer.unref();

void slaEscalation.escalateOverdue().then((count) => {
  if (count > 0) console.info(`Escalated ${count} overdue Effi case(s)`);
}).catch((error: unknown) => console.error("SLA escalation job failed", error));

const slaTimer = setInterval(() => {
  void slaEscalation.escalateOverdue().then((count) => {
    if (count > 0) console.info(`Escalated ${count} overdue Effi case(s)`);
  }).catch((error: unknown) => console.error("SLA escalation job failed", error));
}, 60_000);
slaTimer.unref();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    clearInterval(expiryTimer);
    clearInterval(slaTimer);
    server.close(() => void prisma.$disconnect().finally(() => process.exit(0)));
  });
}
