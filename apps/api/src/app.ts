import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import { pinoHttp } from "pino-http";
import { caseStatusSchema, createDraftSchema, departmentConfigSchema, healthResponseSchema, refreshSessionSchema, reportSubmissionSchema, reportTypeConfigSchema, requestOtpSchema, serviceAreaConfigSchema, transitionCaseSchema, updateDraftSchema, submitResolutionProofSchema, resolutionDecisionSchema, updateProfileSchema, verifyOtpSchema } from "@effi/shared";
import { z } from "zod";
import { requireAuth, type AuthClaims } from "./auth/jwt.js";
import { CaseTransitionError, type CaseTransitionService } from "./services/case-transition.js";
import { DraftService } from "./services/drafts.js";
import type { TelegramBot } from "./integrations/telegram.js";
import type { WhatsAppBot } from "./integrations/whatsapp.js";
import type { RoutingService } from "./services/routing.js";
import { createIpRateLimit } from "./services/rate-limit.js";
import type { AuthService } from "./services/auth.js";
import type { CitizenReportReadService } from "./services/citizen-reports.js";
import type { OfficerCaseService } from "./services/officer-cases.js";
import type { AiService } from "./services/ai.js";
import type { WardAdminService } from "./services/ward-admin.js";
import type { SlaEscalationService } from "./services/sla-escalation.js";
import type { WorkerCaseService } from "./services/worker-cases.js";

type AppOptions = {
  caseService: CaseTransitionService;
  draftService: DraftService;
  telegramBot?: TelegramBot;
  telegramWebhookSecret?: string;
  whatsappBot?: WhatsAppBot;
  whatsappVerifyToken?: string;
  metaAppSecret?: string;
  notifyCaseStatus?: (caseId: string, status: import("@effi/shared").CaseStatus, detail?: string) => Promise<void>;
  notifyReportLinked?: (caseId: string) => Promise<void>;
  routingService?: RoutingService;
  authService?: AuthService;
  citizenReportService?: CitizenReportReadService;
  officerCaseService?: OfficerCaseService;
  aiService?: AiService;
  wardAdminService?: WardAdminService;
  slaEscalationService?: SlaEscalationService;
  workerCaseService?: WorkerCaseService;
  webOrigin?: string;
};

export function createApiApp(options: AppOptions) {
  const app = express();
  const notifyCaseStatus = async (caseId: string, status: import("@effi/shared").CaseStatus, request: express.Request, detail?: string) => {
    try {
      await options.notifyCaseStatus?.(caseId, status, detail);
    } catch (error) {
      request.log?.error({ err: error, caseId, status }, "Case status notification failed");
    }
  };
  const notifyReportLinked = async (caseId: string, request: express.Request) => {
    try { await options.notifyReportLinked?.(caseId); }
    catch (error) { request.log?.error({ err: error, caseId }, "Linked report notification failed"); }
  };
  app.disable("x-powered-by");
  app.use(pinoHttp({
    genReqId: () => randomUUID(),
    customProps: () => ({ service: "effi-api" }),
    redact: { paths: ["req.headers.authorization", "req.headers.cookie", "req.headers.x-telegram-bot-api-secret-token"], censor: "[REDACTED]" },
  }));
  app.use(cors({ origin: options.webOrigin ?? process.env.WEB_ORIGIN ?? "http://localhost:3000" }));
  app.use(express.json({
    limit: "1mb",
    verify: (request, _response, body) => { (request as express.Request & { rawBody?: Buffer }).rawBody = Buffer.from(body); },
  }));

  const api = express.Router();
  api.get("/health", (_request, response) => {
    response.json(healthResponseSchema.parse({ status: "ok", service: "effi-api" }));
  });

  api.post("/auth/otp/request", createIpRateLimit({ limit: 5, windowMs: 60_000 }), async (request, response) => {
    if (!options.authService) return response.status(503).json({ error: { code: "AUTH_NOT_CONFIGURED", message: "Authentication is unavailable" } });
    const parsed = requestOtpSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_REQUEST", message: "A valid E.164 phone number is required", details: parsed.error.issues } });
    const result = await options.authService.requestOtp(parsed.data.phone);
    return response.json({ data: { message: "If this number can be verified, a code has been sent.", expiresInSeconds: result.expiresInSeconds } });
  });
  api.post("/auth/otp/verify", createIpRateLimit({ limit: 10, windowMs: 60_000 }), async (request, response) => {
    if (!options.authService) return response.status(503).json({ error: { code: "AUTH_NOT_CONFIGURED", message: "Authentication is unavailable" } });
    const parsed = verifyOtpSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Phone or verification code is invalid", details: parsed.error.issues } });
    const data = await options.authService.verifyOtp(parsed.data.phone, parsed.data.code);
    return response.json({ data });
  });
  api.post("/auth/refresh", createIpRateLimit({ limit: 30, windowMs: 60_000 }), async (request, response) => {
    if (!options.authService) return response.status(503).json({ error: { code: "AUTH_NOT_CONFIGURED", message: "Authentication is unavailable" } });
    const parsed = refreshSessionSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Refresh token is required" } });
    return response.json({ data: await options.authService.refresh(parsed.data.refreshToken) });
  });
  api.post("/auth/logout", createIpRateLimit({ limit: 30, windowMs: 60_000 }), async (request, response) => {
    if (!options.authService) return response.status(503).json({ error: { code: "AUTH_NOT_CONFIGURED", message: "Authentication is unavailable" } });
    const parsed = refreshSessionSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Refresh token is required" } });
    return response.json({ data: await options.authService.logout(parsed.data.refreshToken) });
  });
  api.get("/users/me", requireAuth, async (_request, response) => {
    if (!options.authService) return response.status(503).json({ error: { code: "AUTH_NOT_CONFIGURED", message: "Authentication is unavailable" } });
    const actor = response.locals.auth as AuthClaims;
    const data = await options.authService.getProfile(actor.id);
    if (!data) return response.status(404).json({ error: { code: "USER_NOT_FOUND", message: "Account was not found" } });
    return response.json({ data });
  });
  api.patch("/users/me", requireAuth, async (request, response) => {
    if (!options.authService) return response.status(503).json({ error: { code: "AUTH_NOT_CONFIGURED", message: "Authentication is unavailable" } });
    const parsed = updateProfileSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Profile update is invalid", details: parsed.error.issues } });
    const actor = response.locals.auth as AuthClaims;
    return response.json({ data: await options.authService.updateProfile(actor.id, parsed.data) });
  });

  api.post("/reports/duplicates", createIpRateLimit({ limit: 20, windowMs: 10 * 60_000 }), requireAuth, async (request, response) => {
    const parsed = reportSubmissionSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Report details are invalid", details: parsed.error.issues } });
    const actor = response.locals.auth as AuthClaims;
    const data = await options.draftService.findCitizenReportDuplicates({ report: parsed.data, actor });
    return response.json({ data });
  });
  api.post("/reports/analyze", createIpRateLimit({ limit: 10, windowMs: 10 * 60_000 }), requireAuth, async (request, response) => {
    const parsed = reportSubmissionSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Report details are invalid", details: parsed.error.issues } });
    const actor = response.locals.auth as AuthClaims;
    if (actor.role !== "citizen") return response.status(403).json({ error: { code: "CITIZEN_REQUIRED", message: "Only a citizen can request report interpretation" } });
    if (!options.aiService?.configured) return response.json({ data: { available: false, assessment: null, reviewToken: null } });
    const { aiReviewToken: _ignoredToken, ...report } = parsed.data;
    const assessment = await options.aiService.interpretReport({ report });
    if (!assessment) return response.json({ data: { available: false, assessment: null, reviewToken: null } });
    return response.json({ data: { available: true, assessment, reviewToken: options.aiService.createReviewToken(actor.id, report, assessment) } });
  });
  api.post("/reports", createIpRateLimit({ limit: 10, windowMs: 10 * 60_000 }), requireAuth, async (request, response) => {
    const parsed = reportSubmissionSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Report details are invalid", details: parsed.error.issues } });
    const actor = response.locals.auth as AuthClaims;
    const data = await options.draftService.submitCitizenReport({ report: parsed.data, actor: { id: actor.id, role: actor.role } });
    if (data.linkedToExisting) await notifyReportLinked(data.caseId, request);
    else await notifyCaseStatus(data.caseId, "NEW", request);
    return response.status(201).json({ data });
  });
  api.get("/report-types", async (_request, response) => {
    if (!options.routingService) return response.status(503).json({ error: { code: "ROUTING_NOT_CONFIGURED", message: "Report categories are unavailable" } });
    const configuration = await options.routingService.getConfiguration();
    return response.json({ data: configuration.reportTypes.map(({ key, label }) => ({ key, label })) });
  });
  api.post("/uploads/evidence", createIpRateLimit({ limit: 10, windowMs: 10 * 60_000 }), requireAuth, express.raw({ type: ["image/jpeg", "image/png", "image/webp"], limit: "10mb" }), async (request, response) => {
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
    const cloudKey = process.env.CLOUDINARY_API_KEY;
    const cloudSecret = process.env.CLOUDINARY_API_SECRET;
    if (!cloudName || !cloudKey || !cloudSecret) return response.status(503).json({ error: { code: "UPLOAD_NOT_CONFIGURED", message: "Evidence uploads are not configured" } });
    if (!Buffer.isBuffer(request.body) || request.body.length === 0) return response.status(400).json({ error: { code: "INVALID_IMAGE", message: "Upload a JPEG, PNG, or WebP image" } });
    const query = z.object({ latitude: z.coerce.number().min(-90).max(90), longitude: z.coerce.number().min(-180).max(180) }).safeParse(request.query);
    if (!query.success) return response.status(400).json({ error: { code: "INVALID_LOCATION", message: "Valid GPS coordinates are required" } });
    const mime = request.header("content-type") ?? "";
    if (!["image/jpeg", "image/png", "image/webp"].includes(mime)) return response.status(415).json({ error: { code: "UNSUPPORTED_IMAGE", message: "Upload a JPEG, PNG, or WebP image" } });

    const timestamp = Math.floor(Date.now() / 1000).toString();
    const capturedAt = new Date(Number(timestamp) * 1000).toISOString();
    const publicId = `effi/app/${randomUUID()}`;
    const context = `latitude=${query.data.latitude}|longitude=${query.data.longitude}|captured_at=${capturedAt}`;
    const signature = createHash("sha1").update(`context=${context}&public_id=${publicId}&timestamp=${timestamp}${cloudSecret}`).digest("hex");
    const body = new FormData();
    const imageBytes = new ArrayBuffer(request.body.byteLength);
    new Uint8Array(imageBytes).set(request.body);
    body.append("file", new Blob([imageBytes], { type: mime }), "evidence");
    body.append("api_key", cloudKey);
    body.append("public_id", publicId);
    body.append("timestamp", timestamp);
    body.append("context", context);
    body.append("signature", signature);
    const upload = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`, { method: "POST", body });
    const result = await upload.json().catch(() => ({})) as { secure_url?: string; public_id?: string; error?: { message?: string } };
    if (!upload.ok || !result.secure_url || !result.public_id) {
      request.log?.error({ status: upload.status, message: result.error?.message }, "Cloudinary evidence upload failed");
      return response.status(502).json({ error: { code: "UPLOAD_FAILED", message: "The evidence image could not be uploaded" } });
    }
    return response.status(201).json({ data: { url: result.secure_url, publicId: result.public_id, latitude: query.data.latitude, longitude: query.data.longitude, capturedAt } });
  });
  api.get("/reports/mine", requireAuth, async (request, response) => {
    if (!options.citizenReportService) return response.status(503).json({ error: { code: "REPORTS_NOT_CONFIGURED", message: "Citizen reports are unavailable" } });
    const query = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(20) }).safeParse(request.query);
    if (!query.success) return response.status(400).json({ error: { code: "INVALID_QUERY", message: "Pagination values are invalid" } });
    const actor = response.locals.auth as AuthClaims;
    return response.json({ data: await options.citizenReportService.listMine({ userId: actor.id, ...query.data }) });
  });

  api.get("/officer/cases", requireAuth, async (request, response) => {
    if (!options.officerCaseService) return response.status(503).json({ error: { code: "OFFICER_QUEUE_UNAVAILABLE", message: "The officer queue is unavailable" } });
    const query = z.object({ status: caseStatusSchema.optional(), page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(25) }).safeParse(request.query);
    if (!query.success) return response.status(400).json({ error: { code: "INVALID_QUERY", message: "Queue filters are invalid" } });
    const actor = response.locals.auth as AuthClaims;
    return response.json({ data: await options.officerCaseService.listQueue({ actorId: actor.id, role: actor.role, ...query.data }) });
  });
  api.post("/officer/cases/:id/assign", requireAuth, async (request, response) => {
    if (!options.officerCaseService) return response.status(503).json({ error: { code: "OFFICER_QUEUE_UNAVAILABLE", message: "The officer queue is unavailable" } });
    const rawId = request.params.id;
    const id = Array.isArray(rawId) ? rawId[0] : rawId;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return response.status(400).json({ error: { code: "INVALID_CASE_ID", message: "Case ID must be a UUID" } });
    const parsed = z.object({ reason: z.string().trim().max(500).default("Taken by officer from the case queue") }).safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Assignment details are invalid" } });
    const actor = response.locals.auth as AuthClaims;
    const result = await options.officerCaseService.assignToSelf(id, actor, parsed.data.reason);
    if (result.statusChanged) await notifyCaseStatus(id, "ASSIGNED", request);
    return response.json({ data: result });
  });
  api.post("/officer/cases/:id/split", requireAuth, async (request, response) => {
    if (!options.officerCaseService) return response.status(503).json({ error: { code: "OFFICER_QUEUE_UNAVAILABLE", message: "The staff workflow is unavailable" } });
    const rawId = request.params.id;
    const id = Array.isArray(rawId) ? rawId[0] : rawId;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return response.status(400).json({ error: { code: "INVALID_CASE_ID", message: "Case ID must be a UUID" } });
    const parsed = z.object({ reportId: z.string().uuid(), reason: z.string().trim().min(10).max(1000) }).safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_REQUEST", message: "A linked report and a clear split reason are required" } });
    const actor = response.locals.auth as AuthClaims;
    const result = await options.officerCaseService.splitLinkedReport({ caseId: id, reportId: parsed.data.reportId, actor, reason: parsed.data.reason });
    await notifyCaseStatus(result.newCaseId, "NEW", request);
    return response.status(201).json({ data: result });
  });
  api.get("/officer/cases/:id/merge-candidates", requireAuth, async (request, response) => {
    if (!options.officerCaseService) return response.status(503).json({ error: { code: "OFFICER_QUEUE_UNAVAILABLE", message: "The staff workflow is unavailable" } });
    const rawId = request.params.id;
    const id = Array.isArray(rawId) ? rawId[0] : rawId;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return response.status(400).json({ error: { code: "INVALID_CASE_ID", message: "Case ID must be a UUID" } });
    const actor = response.locals.auth as AuthClaims;
    return response.json({ data: await options.officerCaseService.listMergeCandidates(id, actor) });
  });
  api.post("/officer/cases/:id/merge", requireAuth, async (request, response) => {
    if (!options.officerCaseService) return response.status(503).json({ error: { code: "OFFICER_QUEUE_UNAVAILABLE", message: "The staff workflow is unavailable" } });
    const rawId = request.params.id;
    const id = Array.isArray(rawId) ? rawId[0] : rawId;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return response.status(400).json({ error: { code: "INVALID_CASE_ID", message: "Case ID must be a UUID" } });
    const parsed = z.object({ targetCaseId: z.string().uuid(), reason: z.string().trim().min(10).max(1000) }).safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Choose a target case and provide a clear merge reason" } });
    const actor = response.locals.auth as AuthClaims;
    const result = await options.officerCaseService.mergeCases({ sourceCaseId: id, targetCaseId: parsed.data.targetCaseId, actor, reason: parsed.data.reason });
    await notifyCaseStatus(result.targetCaseId, result.targetStatus, request, `Case ${result.sourceCaseId} was merged into this case; ${result.movedReports} report(s) were combined.`);
    return response.json({ data: result });
  });
  api.post("/officer/cases/:id/transition", requireAuth, async (request, response) => {
    if (!options.officerCaseService) return response.status(503).json({ error: { code: "OFFICER_QUEUE_UNAVAILABLE", message: "The officer workflow is unavailable" } });
    const rawId = request.params.id;
    const id = Array.isArray(rawId) ? rawId[0] : rawId;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return response.status(400).json({ error: { code: "INVALID_CASE_ID", message: "Case ID must be a UUID" } });
    const parsed = transitionCaseSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Transition request is invalid", details: parsed.error.issues } });
    const actor = response.locals.auth as AuthClaims;
    const result = await options.officerCaseService.transitionInDepartment(id, actor, parsed.data.toStatus, parsed.data.reason);
    await notifyCaseStatus(id, result.toStatus, request, parsed.data.toStatus === "NEEDS_INFO" ? parsed.data.reason : undefined);
    return response.json({ data: result });
  });

  const requireAdmin = (request: express.Request, response: express.Response) => {
    const actor = response.locals.auth as AuthClaims | undefined;
    if (!actor) {
      response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "A valid access token is required" } });
      return false;
    }
    if (actor.role !== "admin") {
      response.status(403).json({ error: { code: "ADMIN_REQUIRED", message: "Only an administrator can configure routing" } });
      return false;
    }
    return true;
  };

  api.get("/ward/dashboard", requireAuth, async (_request, response) => {
    const actor = response.locals.auth as AuthClaims;
    if (actor.role !== "ward_admin") return response.status(403).json({ error: { code: "WARD_ADMIN_REQUIRED", message: "This dashboard is for assigned ward administrators" } });
    if (!options.wardAdminService) return response.status(503).json({ error: { code: "WARD_DASHBOARD_UNAVAILABLE", message: "Ward dashboard is unavailable" } });
    return response.json({ data: await options.wardAdminService.getDashboard(actor.id) });
  });

  api.get("/worker/dashboard", requireAuth, async (_request, response) => {
    const actor = response.locals.auth as AuthClaims;
    if (actor.role !== "worker") return response.status(403).json({ error: { code: "WORKER_REQUIRED", message: "This dashboard is for assigned field workers" } });
    if (!options.workerCaseService) return response.status(503).json({ error: { code: "WORKER_DASHBOARD_UNAVAILABLE", message: "Worker dashboard is unavailable" } });
    return response.json({ data: await options.workerCaseService.getDashboard(actor.id) });
  });

  api.post("/ward/cases/:id/assign-work", requireAuth, async (request, response) => {
    const actor = response.locals.auth as AuthClaims;
    if (actor.role !== "ward_admin") return response.status(403).json({ error: { code: "WARD_ADMIN_REQUIRED", message: "Only a ward officer can assign ward work" } });
    if (!options.wardAdminService) return response.status(503).json({ error: { code: "WARD_WORK_UNAVAILABLE", message: "Ward work assignment is unavailable" } });
    const rawId = request.params.id;
    const id = Array.isArray(rawId) ? rawId[0] : rawId;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return response.status(400).json({ error: { code: "INVALID_CASE_ID", message: "Case ID must be a UUID" } });
    const parsed = z.object({ workerName: z.string().trim().min(2).max(160), workerPhone: z.string().trim().regex(/^\+[1-9]\d{7,14}$/) }).safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Worker name and an international phone number are required", details: parsed.error.issues } });
    const result = await options.wardAdminService.assignWorker({ caseId: id, actorId: actor.id, ...parsed.data });
    if (result.fromStatus !== result.toStatus) await notifyCaseStatus(id, result.toStatus, request, "A worker was assigned to this case.");
    return response.json({ data: result });
  });

  api.get("/admin/ward-admins", requireAuth, async (request, response) => {
    if (!requireAdmin(request, response)) return;
    if (!options.wardAdminService) return response.status(503).json({ error: { code: "WARD_ADMIN_UNAVAILABLE", message: "Ward administration is unavailable" } });
    return response.json({ data: await options.wardAdminService.listWardAdmins() });
  });
  api.get("/admin/alerts/overdue", requireAuth, async (request, response) => {
    if (!requireAdmin(request, response)) return;
    if (!options.slaEscalationService) return response.status(503).json({ error: { code: "SLA_ALERTS_UNAVAILABLE", message: "Overdue case alerts are unavailable" } });
    return response.json({ data: await options.slaEscalationService.listAdminAlerts() });
  });
  api.put("/admin/ward-admins", requireAuth, async (request, response) => {
    if (!requireAdmin(request, response)) return;
    if (!options.wardAdminService) return response.status(503).json({ error: { code: "WARD_ADMIN_UNAVAILABLE", message: "Ward administration is unavailable" } });
    const parsed = z.object({
      name: z.string().trim().min(2).max(160),
      phone: z.string().regex(/^\+[1-9]\d{7,14}$/),
      wardIds: z.array(z.string().trim().min(1).max(80)).min(1).max(100),
    }).safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Name, international phone number, and at least one ward are required", details: parsed.error.issues } });
    return response.json({ data: await options.wardAdminService.assignWardAdmin(parsed.data) });
  });

  api.get("/admin/routing/config", requireAuth, async (request, response) => {
    if (!requireAdmin(request, response)) return;
    if (!options.routingService) return response.status(503).json({ error: { code: "ROUTING_NOT_CONFIGURED", message: "Routing configuration is unavailable" } });
    return response.json({ data: await options.routingService.getConfiguration() });
  });
  api.put("/admin/departments", requireAuth, async (request, response) => {
    if (!requireAdmin(request, response)) return;
    if (!options.routingService) return response.status(503).json({ error: { code: "ROUTING_NOT_CONFIGURED", message: "Routing configuration is unavailable" } });
    const parsed = departmentConfigSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Department configuration is invalid", details: parsed.error.issues } });
    return response.status(200).json({ data: await options.routingService.configureDepartment(parsed.data) });
  });
  api.put("/admin/report-types", requireAuth, async (request, response) => {
    if (!requireAdmin(request, response)) return;
    if (!options.routingService) return response.status(503).json({ error: { code: "ROUTING_NOT_CONFIGURED", message: "Routing configuration is unavailable" } });
    const parsed = reportTypeConfigSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Report type configuration is invalid", details: parsed.error.issues } });
    return response.status(200).json({ data: await options.routingService.configureReportType(parsed.data) });
  });
  api.put("/admin/service-areas", requireAuth, async (request, response) => {
    if (!requireAdmin(request, response)) return;
    if (!options.routingService) return response.status(503).json({ error: { code: "ROUTING_NOT_CONFIGURED", message: "Routing configuration is unavailable" } });
    const parsed = serviceAreaConfigSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Service area configuration is invalid", details: parsed.error.issues } });
    return response.status(200).json({ data: await options.routingService.configureServiceArea(parsed.data) });
  });

  api.post("/integrations/telegram/webhook", createIpRateLimit({ limit: 600, windowMs: 60_000 }), async (request, response) => {
    const providedSecret = request.header("x-telegram-bot-api-secret-token") ?? "";
    const expectedSecret = options.telegramWebhookSecret ?? "";
    if (!options.telegramBot || !expectedSecret) {
      response.status(503).json({ error: { code: "TELEGRAM_NOT_CONFIGURED", message: "Telegram integration is not configured" } });
      return;
    }
    const supplied = Buffer.from(providedSecret);
    const expected = Buffer.from(expectedSecret);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      response.status(401).json({ error: { code: "INVALID_WEBHOOK_SECRET", message: "Telegram webhook secret is invalid" } });
      return;
    }
    await options.telegramBot.handleUpdate(request.body);
    response.json({ ok: true });
  });

  api.get("/integrations/whatsapp/webhook", (request, response) => {
    const mode = request.query["hub.mode"];
    const token = request.query["hub.verify_token"];
    const challenge = request.query["hub.challenge"];
    if (!options.whatsappBot || !options.whatsappVerifyToken) {
      response.status(503).send("WhatsApp integration is not configured");
      return;
    }
    if (mode !== "subscribe" || token !== options.whatsappVerifyToken || typeof challenge !== "string") {
      response.sendStatus(403);
      return;
    }
    response.status(200).type("text/plain").send(challenge);
  });

  api.post("/integrations/whatsapp/webhook", createIpRateLimit({ limit: 600, windowMs: 60_000 }), async (request, response) => {
    if (!options.whatsappBot || !options.metaAppSecret) {
      response.status(503).json({ error: { code: "WHATSAPP_NOT_CONFIGURED", message: "WhatsApp integration is not configured" } });
      return;
    }
    const signature = request.header("x-hub-signature-256") ?? "";
    const rawBody = (request as express.Request & { rawBody?: Buffer }).rawBody;
    if (!rawBody || !/^sha256=[0-9a-f]{64}$/i.test(signature)) {
      response.sendStatus(401);
      return;
    }
    const expected = `sha256=${createHmac("sha256", options.metaAppSecret).update(rawBody).digest("hex")}`;
    const suppliedBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expected);
    if (suppliedBuffer.length !== expectedBuffer.length || !timingSafeEqual(suppliedBuffer, expectedBuffer)) {
      response.sendStatus(401);
      return;
    }
    await options.whatsappBot.handleUpdate(request.body);
    response.sendStatus(200);
  });

  api.post("/drafts", createIpRateLimit({ limit: 10, windowMs: 10 * 60_000 }), async (request, response) => {
    const parsed = createDraftSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Draft request is invalid", details: parsed.error.issues } });
      return;
    }
    const data = await options.draftService.create(parsed.data);
    response.status(201).json({ data });
  });

  api.patch("/drafts/:id", createIpRateLimit({ limit: 40, windowMs: 60_000 }), async (request, response) => {
    const rawId = request.params.id;
    const id = Array.isArray(rawId) ? rawId[0] : rawId;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      response.status(400).json({ error: { code: "INVALID_DRAFT_ID", message: "Draft ID must be a UUID" } });
      return;
    }
    const parsed = updateDraftSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Draft update is invalid", details: parsed.error.issues } });
      return;
    }
    const data = await options.draftService.update({ draftId: id, ...parsed.data });
    response.json({ data });
  });

  api.post("/drafts/:id/duplicates", createIpRateLimit({ limit: 20, windowMs: 60_000 }), async (request, response) => {
    const rawId = request.params.id;
    const id = Array.isArray(rawId) ? rawId[0] : rawId;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      response.status(400).json({ error: { code: "INVALID_DRAFT_ID", message: "Draft ID must be a UUID" } });
      return;
    }
    const parsed = z.object({ claimToken: z.string().min(20).max(200) }).safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Draft claim token is required" } });
      return;
    }
    const data = await options.draftService.findDuplicateCandidates({ draftId: id, claimToken: parsed.data.claimToken });
    response.json({ data });
  });

  api.post("/drafts/:id/claim", createIpRateLimit({ limit: 10, windowMs: 60_000 }), requireAuth, async (request, response) => {
    const rawId = request.params.id;
    const id = Array.isArray(rawId) ? rawId[0] : rawId;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      response.status(400).json({ error: { code: "INVALID_DRAFT_ID", message: "Draft ID must be a UUID" } });
      return;
    }
    const tokenBody = z.object({ claimToken: z.string().min(20).max(200) }).safeParse(request.body);
    if (!tokenBody.success) {
      response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Draft claim token is required" } });
      return;
    }
    const actor = response.locals.auth as AuthClaims;
    const data = await options.draftService.claim({ draftId: id, claimToken: tokenBody.data.claimToken, actor });
    await notifyCaseStatus(data.caseId, "NEW", request);
    response.json({ data });
  });

  api.post("/cases/:id/transition", requireAuth, async (request, response) => {
    const rawId = request.params.id;
    const id = Array.isArray(rawId) ? rawId[0] : rawId;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      response.status(400).json({ error: { code: "INVALID_CASE_ID", message: "Case ID must be a UUID" } });
      return;
    }

    const parsed = transitionCaseSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({
        error: { code: "INVALID_REQUEST", message: "Transition request is invalid", details: parsed.error.issues },
      });
      return;
    }

    const actor = response.locals.auth as AuthClaims;
    if (actor.role === "worker") return response.status(403).json({ error: { code: "USE_WORKER_PROOF_FLOW", message: "Workers must submit an after-photo through the assigned task" } });
    if (actor.role === "officer" || actor.role === "supervisor" || actor.role === "admin") {
      if (!options.officerCaseService) return response.status(503).json({ error: { code: "OFFICER_QUEUE_UNAVAILABLE", message: "The staff workflow is unavailable" } });
    } else if (actor.role === "ward_admin" && !options.wardAdminService) {
      return response.status(503).json({ error: { code: "WARD_WORK_UNAVAILABLE", message: "Ward case updates are unavailable" } });
    } else if (actor.role === "citizen" && options.citizenReportService) {
      const ownedCase = await options.citizenReportService.getCase(id, { id: actor.id, role: actor.role });
      if (!ownedCase) return response.status(404).json({ error: { code: "CASE_NOT_FOUND", message: "Case not found" } });
    }
    const result = actor.role === "officer" || actor.role === "supervisor" || actor.role === "admin"
      ? await options.officerCaseService!.transitionInDepartment(id, actor, parsed.data.toStatus, parsed.data.reason)
      : actor.role === "ward_admin"
        ? await options.wardAdminService!.transitionAssignedCase(id, actor.id, parsed.data.toStatus, parsed.data.reason)
      : await options.caseService.transition({ caseId: id, toStatus: parsed.data.toStatus, reason: parsed.data.reason, actor: { id: actor.id, role: actor.role } });
    await notifyCaseStatus(result.id, result.toStatus, request, parsed.data.toStatus === "NEEDS_INFO" ? parsed.data.reason : undefined);
    response.json({ data: result });
  });

  api.get("/cases/:id", requireAuth, async (request, response) => {
    if (!options.citizenReportService) return response.status(503).json({ error: { code: "CASES_NOT_CONFIGURED", message: "Case details are unavailable" } });
    const rawId = request.params.id;
    const id = Array.isArray(rawId) ? rawId[0] : rawId;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      return response.status(400).json({ error: { code: "INVALID_CASE_ID", message: "Case ID must be a UUID" } });
    }
    const actor = response.locals.auth as AuthClaims;
    const data = await options.citizenReportService.getCase(id, { id: actor.id, role: actor.role });
    if (!data) return response.status(404).json({ error: { code: "CASE_NOT_FOUND", message: "Case not found" } });
    return response.json({ data });
  });

  api.post("/cases/:id/resolution-proof", requireAuth, async (request, response) => {
    const id = request.params.id;
    if (Array.isArray(id) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id ?? "")) return response.status(400).json({ error: { code: "INVALID_CASE_ID", message: "Case ID must be a UUID" } });
    const parsed = submitResolutionProofSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Resolution proof is invalid", details: parsed.error.issues } });
    const actor = response.locals.auth as AuthClaims;
    if (!options.officerCaseService) return response.status(503).json({ error: { code: "OFFICER_QUEUE_UNAVAILABLE", message: "The staff workflow is unavailable" } });
    if (actor.role === "worker") {
      if (!options.workerCaseService) return response.status(503).json({ error: { code: "WORKER_CASES_UNAVAILABLE", message: "Worker case access is unavailable" } });
      await options.workerCaseService.assertAssignedCase(actor.id, id);
    } else if (actor.role === "ward_admin") {
      if (!options.wardAdminService) return response.status(503).json({ error: { code: "WARD_WORK_UNAVAILABLE", message: "Ward case access is unavailable" } });
      await options.wardAdminService.assertAssignedCase(actor.id, id);
    } else await options.officerCaseService.assertResolutionProofAccess(id, actor, "submit");
    const { reason, aiComparisonConsent, ...proof } = parsed.data;
    const before = aiComparisonConsent && options.aiService && options.citizenReportService
      ? await options.citizenReportService.getBeforeEvidence(id, { id: actor.id, role: actor.role })
      : null;
    const aiAssessment = before && options.aiService
      ? await options.aiService.compareResolution({ beforeUrl: before.beforeUrl, afterUrl: proof.url, issueDescription: before.issueDescription, completionNotes: proof.notes })
      : null;
    const data = await options.caseService.submitResolutionProof({ caseId: id, actor: { id: actor.id, role: actor.role }, reason, proof: { ...proof, capturedAt: new Date(proof.capturedAt), aiAssessment } });
    await notifyCaseStatus(id, data.status, request);
    return response.status(201).json({ data });
  });

  api.post("/cases/:id/resolution-review", requireAuth, async (request, response) => {
    const id = request.params.id;
    if (Array.isArray(id) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id ?? "")) return response.status(400).json({ error: { code: "INVALID_CASE_ID", message: "Case ID must be a UUID" } });
    const parsed = resolutionDecisionSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Resolution decision is invalid", details: parsed.error.issues } });
    const actor = response.locals.auth as AuthClaims;
    if (!options.officerCaseService) return response.status(503).json({ error: { code: "OFFICER_QUEUE_UNAVAILABLE", message: "The staff workflow is unavailable" } });
    if (actor.role === "worker") return response.status(403).json({ error: { code: "WARD_REVIEW_REQUIRED", message: "Workers cannot review or close their own submitted work" } });
    if (actor.role === "ward_admin") {
      if (!options.wardAdminService) return response.status(503).json({ error: { code: "WARD_WORK_UNAVAILABLE", message: "Ward case access is unavailable" } });
      await options.wardAdminService.assertAssignedCase(actor.id, id);
    } else await options.officerCaseService.assertResolutionProofAccess(id, actor, "review");
    const data = await options.caseService.decideResolution({ caseId: id, actor: { id: actor.id, role: actor.role }, ...parsed.data });
    await notifyCaseStatus(id, data.toStatus, request);
    return response.json({ data });
  });

  api.post("/cases/:id/reopen", requireAuth, async (request, response) => {
    const id = request.params.id;
    if (Array.isArray(id) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i.test(id ?? "")) return response.status(400).json({ error: { code: "INVALID_CASE_ID", message: "Case ID must be a UUID" } });
    const parsed = z.object({ reason: z.string().trim().min(1).max(1000) }).safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_REQUEST", message: "A reopen reason is required" } });
    const actor = response.locals.auth as AuthClaims;
    if (actor.role === "citizen" && options.citizenReportService) {
      const visible = await options.citizenReportService.getCase(id, actor);
      if (!visible) return response.status(404).json({ error: { code: "CASE_NOT_FOUND", message: "Case not found" } });
      if (visible.status === "RESOLVED") await options.citizenReportService.assertResolutionConfirmationOpen(id, actor.id);
    }
    const data = await options.caseService.reopen({ caseId: id, actor: { id: actor.id, role: actor.role }, reason: parsed.data.reason });
    await notifyCaseStatus(id, data.toStatus, request);
    return response.json({ data });
  });

  api.post("/cases/:id/confirm-fix", requireAuth, async (request, response) => {
    if (!options.citizenReportService) return response.status(503).json({ error: { code: "CASES_NOT_CONFIGURED", message: "Case confirmation is unavailable" } });
    const rawId = request.params.id;
    const id = Array.isArray(rawId) ? rawId[0] : rawId;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return response.status(400).json({ error: { code: "INVALID_CASE_ID", message: "Case ID must be a UUID" } });
    const parsed = z.object({ decision: z.enum(["FIXED", "STILL_THERE"]) }).safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Choose whether the issue is fixed" } });
    const actor = response.locals.auth as AuthClaims;
    if (actor.role !== "citizen") return response.status(403).json({ error: { code: "CITIZEN_REQUIRED", message: "Only the reporting citizen can confirm the fix" } });
    if (parsed.data.decision === "FIXED") return response.json({ data: await options.citizenReportService.confirmFix(id, actor.id) });
    await options.citizenReportService.assertResolutionConfirmationOpen(id, actor.id);
    const data = await options.caseService.reopen({ caseId: id, actor, reason: "Citizen reported that the issue is still present" });
    await notifyCaseStatus(id, data.toStatus, request);
    return response.json({ data: { ...data, confirmation: "STILL_THERE" } });
  });

  app.use("/api/v1", api);
  app.use((_request, response) => {
    response.status(404).json({ error: { code: "NOT_FOUND", message: "Route not found" } });
  });

  const errors: ErrorRequestHandler = (error, request, response, _next) => {
    if (error instanceof CaseTransitionError) {
      response.status(error.statusCode).json({ error: { code: error.code, message: error.message } });
      return;
    }
    if (error instanceof SyntaxError && "body" in error) {
      response.status(400).json({ error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } });
      return;
    }
    request.log?.error({ err: error }, "Unhandled request error");
    response.status(500).json({ error: { code: "INTERNAL_ERROR", message: "An unexpected error occurred" } });
  };
  app.use(errors);
  return app;
}
