import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  reportSubmissionSchema,
  type CreateDraftInput,
  type ReportSubmission,
} from "@effi/shared";
import type { Prisma } from "../../generated/prisma/client.js";
import { Channel as PrismaChannel } from "../../generated/prisma/enums.js";
import type { CaseDelegate } from "../../generated/prisma/models/Case.js";
import type { DraftDelegate } from "../../generated/prisma/models/Draft.js";
import type { ReportDelegate } from "../../generated/prisma/models/Report.js";
import type { UserDelegate } from "../../generated/prisma/models/User.js";
import type { PrismaClient } from "../../generated/prisma/client.js";
import type { CaseActor } from "./case-transition.js";
import { CaseTransitionError, transitionInTransaction } from "./case-transition.js";
import { caseTransactionFromPrisma } from "../db/prisma.js";
import type { RoutingService } from "./routing.js";
import type { AiService } from "./ai.js";

const channelToPrisma = {
  app: "APP",
  telegram: "TELEGRAM",
  whatsapp: "WHATSAPP",
} as const satisfies Record<CreateDraftInput["channel"], PrismaChannel>;

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function safeTokenMatch(token: string, expectedHash: string) {
  const supplied = Buffer.from(hashToken(token), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function assertEvidenceNearLocation(report: ReportSubmission) {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = radians(report.evidence.latitude - report.latitude);
  const dLng = radians(report.evidence.longitude - report.longitude);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(radians(report.latitude)) * Math.cos(radians(report.evidence.latitude)) * Math.sin(dLng / 2) ** 2;
  const distanceMeters = 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  if (distanceMeters > 100) {
    throw new CaseTransitionError(422, "EVIDENCE_LOCATION_MISMATCH", "Evidence GPS must be within 100 meters of the reported pin");
  }
  if (new Date(report.evidence.capturedAt).getTime() > Date.now() + 5 * 60_000) {
    throw new CaseTransitionError(422, "EVIDENCE_CAPTURE_TIME_INVALID", "Evidence capture time cannot be in the future");
  }
}

type PhaseOneTx = {
  case: CaseDelegate;
  draft: DraftDelegate;
  report: ReportDelegate;
  user: UserDelegate;
  channelLink: Prisma.TransactionClient["channelLink"];
  caseLink: Prisma.TransactionClient["caseLink"];
  auditLog: Prisma.TransactionClient["auditLog"];
};

const duplicateStatuses = ["NEW", "NEEDS_INFO", "ASSIGNED", "UNDER_INSPECTION", "WORK_IN_PROGRESS", "RESOLUTION_PENDING_VERIFICATION", "REOPENED"] as const;

function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number) {
  const rad = (n: number) => n * Math.PI / 180;
  const dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function textSimilarity(left: string, right: string) {
  const tokens = (value: string) => new Set(value.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter((word) => word.length > 2));
  const a = tokens(left), b = tokens(right);
  if (!a.size || !b.size) return 0;
  let common = 0;
  for (const word of a) if (b.has(word)) common++;
  return common / (a.size + b.size - common);
}

async function duplicateCandidates(db: PhaseOneTx, report: ReportSubmission, excludeCaseId?: string, reporterId?: string) {
  const latDelta = 500 / 111_000;
  const lngDelta = 500 / (111_000 * Math.max(0.01, Math.cos(report.latitude * Math.PI / 180)));
  const possible: Array<{ id: string; status: string; typeKey: string | null; locationLat: number | null; locationLng: number | null; createdAt: Date; reports: Array<{ description: string; reporterId: string }> }> = await db.case.findMany({
    where: {
      id: excludeCaseId ? { not: excludeCaseId } : undefined,
      typeKey: report.typeKey,
      status: { in: [...duplicateStatuses] },
      locationLat: { gte: report.latitude - latDelta, lte: report.latitude + latDelta },
      locationLng: { gte: report.longitude - lngDelta, lte: report.longitude + lngDelta },
    },
    select: {
      id: true, status: true, typeKey: true, locationLat: true, locationLng: true, createdAt: true,
      reports: { select: { description: true, reporterId: true }, orderBy: { createdAt: "desc" }, take: 50 },
    },
    take: 100,
  });
  type DuplicateMatch = { caseId: string; status: string; typeKey: string | null; matchScore: number; distanceMeters: number; approximateLocation: { latitude: number; longitude: number }; createdAt: Date; sameCitizenReport: boolean };
  const matches: DuplicateMatch[] = possible.flatMap((candidate): DuplicateMatch[] => {
    if (candidate.locationLat == null || candidate.locationLng == null) return [];
    const distance = distanceMeters(report.latitude, report.longitude, candidate.locationLat, candidate.locationLng);
    if (distance > 500) return [];
    const similarity = textSimilarity(report.description, candidate.reports[0]?.description ?? "");
    const score = Math.round((0.45 * (1 - distance / 500) + 0.35 + 0.2 * similarity) * 100) / 100;
    if (score < 0.55) return [];
    return [{
      caseId: candidate.id,
      status: candidate.status,
      typeKey: candidate.typeKey,
      matchScore: score,
      distanceMeters: Math.round(distance),
      approximateLocation: { latitude: Math.round(candidate.locationLat * 100) / 100, longitude: Math.round(candidate.locationLng * 100) / 100 },
      createdAt: candidate.createdAt,
      sameCitizenReport: Boolean(reporterId && candidate.reports.some((existing) => existing.reporterId === reporterId)),
    }];
  });
  return matches.sort((a: DuplicateMatch, b: DuplicateMatch) => b.matchScore - a.matchScore).slice(0, 10);
}

export class DraftService {
  constructor(private readonly client: PrismaClient, private readonly draftTtlHours = 48, private readonly routing?: RoutingService, private readonly ai?: AiService) {}

  isAiConfigured() { return Boolean(this.ai?.configured); }

  async interpretReport(report: ReportSubmission) {
    if (!this.ai) return null;
    const { aiReviewToken: _token, ...cleanReport } = report;
    return this.ai.interpretReport({ report: cleanReport });
  }

  async findCitizenReportDuplicates(input: { report: ReportSubmission; actor: CaseActor }) {
    if (input.actor.role !== "citizen" || !input.actor.id) throw new CaseTransitionError(403, "CITIZEN_REQUIRED", "Only an authenticated citizen can check for matching cases");
    if (!this.routing) throw new CaseTransitionError(503, "ROUTING_NOT_CONFIGURED", "Report routing is unavailable");
    assertEvidenceNearLocation(input.report);
    return this.client.$transaction(async (tx) => {
      const db = tx as unknown as PhaseOneTx;
      const user = await db.user.findUnique({ where: { id: input.actor.id! }, select: { id: true, role: true } });
      if (!user || user.role !== "CITIZEN") throw new CaseTransitionError(403, "CITIZEN_REQUIRED", "Authenticated citizen account was not found");
      await this.routing!.resolve({ typeKey: input.report.typeKey, description: input.report.description, latitude: input.report.latitude, longitude: input.report.longitude }, tx);
      return duplicateCandidates(db, input.report, undefined, user.id);
    });
  }

  async create(input: CreateDraftInput) {
    const claimToken = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + this.draftTtlHours * 60 * 60 * 1000);
    const record = await this.client.$transaction(async (tx) => {
      const db = tx as unknown as PhaseOneTx;
      const caseRecord = await db.case.create({ data: {} });
      return db.draft.create({
        data: {
          channel: channelToPrisma[input.channel],
          externalId: input.externalId,
          payload: input.payload as Prisma.InputJsonValue,
          claimTokenHash: hashToken(claimToken),
          expiresAt,
          caseId: caseRecord.id,
        },
        select: { id: true, expiresAt: true },
      });
    });
    return { ...record, claimToken };
  }

  async submitCitizenReport(input: { report: ReportSubmission; actor: CaseActor }) {
    if (input.actor.role !== "citizen" || !input.actor.id) {
      throw new CaseTransitionError(403, "CITIZEN_REQUIRED", "Only an authenticated citizen can submit a report");
    }
    if (!this.routing) throw new CaseTransitionError(503, "ROUTING_NOT_CONFIGURED", "Report routing is unavailable");
    assertEvidenceNearLocation(input.report);
    const { aiReviewToken, aiReviewDeclined, ...report } = input.report;
    let aiInterpretation = aiReviewToken ? this.ai?.verifyReviewToken(aiReviewToken, input.actor.id, report) ?? null : null;
    if (aiReviewToken && !aiInterpretation) throw new CaseTransitionError(409, "AI_REVIEW_EXPIRED", "The report changed or its AI review expired. Review the report again before submitting.");
    if (!aiReviewDeclined) aiInterpretation ??= await this.ai?.interpretReport({ report }) ?? null;

    return this.client.$transaction(async (tx) => {
      const db = tx as unknown as PhaseOneTx;
      const user = await db.user.findUnique({ where: { id: input.actor.id! }, select: { id: true, role: true } });
      if (!user || user.role !== "CITIZEN") throw new CaseTransitionError(403, "CITIZEN_REQUIRED", "Authenticated citizen account was not found");
      const routing = await this.routing!.resolve({
        typeKey: report.typeKey,
        description: report.description,
        latitude: report.latitude,
        longitude: report.longitude,
      }, tx);
      const candidates = await duplicateCandidates(db, report, undefined, user.id);
      const selectedMatch = report.linkToCaseId ? candidates.find((candidate) => candidate.caseId === report.linkToCaseId) : undefined;
      if (report.linkToCaseId && !selectedMatch) throw new CaseTransitionError(409, "DUPLICATE_MATCH_EXPIRED", "That case is no longer a valid nearby match; review the suggestions again");
      const linkedCase = selectedMatch ? await db.case.findUnique({ where: { id: selectedMatch.caseId }, select: { id: true, status: true, departmentId: true, linkedCount: true } }) : null;
      if (selectedMatch && (!linkedCase || !duplicateStatuses.includes(linkedCase.status as (typeof duplicateStatuses)[number]))) throw new CaseTransitionError(409, "CASE_NOT_LINKABLE", "That case is no longer active");
      if (linkedCase && linkedCase.departmentId !== routing.departmentId) throw new CaseTransitionError(409, "DUPLICATE_DEPARTMENT_MISMATCH", "The selected case belongs to a different department; submit this as a new case instead");
      const caseRecord = linkedCase ?? await db.case.create({
        data: {
          typeKey: report.typeKey,
          summary: report.description,
          locationLat: report.latitude,
          locationLng: report.longitude,
          priority: routing.priority,
          departmentId: routing.departmentId,
          wardId: routing.wardId,
          slaDueAt: routing.slaDueAt,
        },
        select: { id: true },
      });
      const reportRecord = await db.report.create({
        data: {
          caseId: caseRecord.id,
          reporterId: user.id,
          description: report.description,
          locationLat: report.latitude,
          locationLng: report.longitude,
          aiInterpretation: aiInterpretation ? aiInterpretation as Prisma.InputJsonValue : undefined,
          sourceChannel: "APP",
          duplicateScore: selectedMatch?.matchScore ?? candidates[0]?.matchScore,
          evidence: {
            create: {
              kind: "before",
              url: report.evidence.url,
              publicId: report.evidence.publicId,
              uploaderId: user.id,
              gpsLat: report.evidence.latitude,
              gpsLng: report.evidence.longitude,
              capturedAt: new Date(report.evidence.capturedAt),
              checks: { gpsWithin100m: true, captureTimeNotFuture: true, cloudinaryHost: true },
            },
          },
        },
        select: { id: true },
      });
      if (selectedMatch && linkedCase) {
        await db.case.update({ where: { id: linkedCase.id }, data: { linkedCount: { increment: 1 } } });
        await db.caseLink.create({ data: { reportId: reportRecord.id, caseId: linkedCase.id, linkedBy: user.id, matchScore: selectedMatch.matchScore } });
        await db.auditLog.create({
          data: {
            caseId: linkedCase.id, actorId: user.id, actorRole: "CITIZEN", action: "REPORT_LINKED",
            before: { linkedCount: linkedCase.linkedCount }, after: { linkedCount: linkedCase.linkedCount + 1, reportId: reportRecord.id, matchScore: selectedMatch.matchScore },
            reason: "Citizen reviewed and attached a related report to an active case",
          },
        });
      } else {
        await transitionInTransaction(caseTransactionFromPrisma(tx), {
          caseId: caseRecord.id,
          toStatus: "NEW",
          actor: input.actor,
          reason: "Citizen reviewed and submitted the report from the app",
          operation: "citizen_report",
        });
      }
      return { caseId: caseRecord.id, reportId: reportRecord.id, linked: Boolean(selectedMatch), linkedToExisting: Boolean(selectedMatch), possibleDuplicates: candidates, matchScore: selectedMatch?.matchScore ?? null };
    });
  }

  async update(input: { draftId: string; claimToken: string; payload: Record<string, unknown> }) {
    const result = await this.client.$transaction(async (tx) => {
      const db = tx as unknown as PhaseOneTx;
      const draft = await db.draft.findUnique({ where: { id: input.draftId }, select: { id: true, caseId: true, claimTokenHash: true, expiresAt: true, status: true } });
      if (!draft || !safeTokenMatch(input.claimToken, draft.claimTokenHash)) {
        throw new CaseTransitionError(404, "DRAFT_NOT_FOUND", "Draft not found");
      }
      if (draft.status !== "OPEN") {
        throw new CaseTransitionError(409, "DRAFT_NOT_OPEN", "Draft is no longer available to update");
      }
      if (draft.expiresAt <= new Date()) {
        await db.draft.update({ where: { id: draft.id }, data: { status: "EXPIRED", payload: {} } });
        await transitionInTransaction(caseTransactionFromPrisma(tx), {
          caseId: draft.caseId,
          toStatus: "EXPIRED",
          actor: { id: null, role: "system" },
          reason: "Draft expired before authentication",
        });
        return { expired: true as const };
      }
      const updated = await db.draft.update({
        where: { id: draft.id },
        data: { payload: input.payload as Prisma.InputJsonValue },
        select: { id: true, expiresAt: true },
      });
      return { expired: false as const, ...updated };
    });
    if (result.expired) throw new CaseTransitionError(410, "DRAFT_EXPIRED", "Draft expired before it could be updated");
    return result;
  }

  async claim(input: { draftId: string; claimToken: string; actor: CaseActor }) {
    return this.claimDraft(input);
  }

  async claimTelegramDraft(input: { externalId: string; actor: CaseActor }) {
    return this.claimDraft({ ...input, channel: "TELEGRAM" });
  }

  private async claimDraft(input: { actor: CaseActor } & ({ draftId: string; claimToken: string } | { channel: "TELEGRAM"; externalId: string })) {
    if (input.actor.role !== "citizen") {
      throw new CaseTransitionError(403, "CITIZEN_REQUIRED", "Only an authenticated citizen can claim a report draft");
    }

    const result = await this.client.$transaction(async (tx) => {
      const db = tx as unknown as PhaseOneTx;
      const draft = "draftId" in input
        ? await db.draft.findUnique({ where: { id: input.draftId }, include: { case: true } })
        : await db.draft.findFirst({ where: { channel: input.channel, externalId: input.externalId, status: "OPEN" }, orderBy: { createdAt: "desc" }, include: { case: true } });
      if (!draft || ("claimToken" in input && !safeTokenMatch(input.claimToken, draft.claimTokenHash))) {
        throw new CaseTransitionError(404, "DRAFT_NOT_FOUND", "Draft not found");
      }
      if (draft.status !== "OPEN") {
        throw new CaseTransitionError(409, "DRAFT_NOT_OPEN", "Draft is no longer available to claim");
      }
      if (draft.expiresAt <= new Date()) {
        await db.draft.update({ where: { id: draft.id }, data: { status: "EXPIRED", payload: {} } });
        await transitionInTransaction(caseTransactionFromPrisma(tx), {
          caseId: draft.caseId,
          toStatus: "EXPIRED",
          actor: { id: null, role: "system" },
          reason: "Draft expired before authentication",
        });
        return { expired: true as const };
      }

      const user = await db.user.findUnique({ where: { id: input.actor.id ?? "" }, select: { id: true, role: true } });
      if (!user || user.role !== "CITIZEN") {
        throw new CaseTransitionError(403, "CITIZEN_REQUIRED", "Authenticated citizen account was not found");
      }

      const parsed = reportSubmissionSchema.safeParse(draft.payload);
      if (!parsed.success) {
        throw new CaseTransitionError(422, "REPORT_INCOMPLETE", "Draft needs a description, category, GPS pin and evidence before it can be submitted");
      }
      const report = parsed.data;
      assertEvidenceNearLocation(report);
      const draftPayload = draft.payload as Record<string, unknown>;
      if (draft.channel === "TELEGRAM" && draftPayload.aiReviewConfirmed !== true) {
        throw new CaseTransitionError(409, "AI_REVIEW_REQUIRED", "Review and confirm the report summary in Telegram before claiming this draft");
      }
      const aiInterpretation = this.ai?.parseAssessment(draftPayload.aiAssessment) ?? null;
      const routing = await this.routing?.resolve({ typeKey: report.typeKey, description: report.description, latitude: report.latitude, longitude: report.longitude }, tx);
      const candidates = await duplicateCandidates(db, report, draft.caseId);

      const reportRecord = await db.report.create({
        data: {
          caseId: draft.caseId,
          reporterId: user.id,
          description: report.description,
          locationLat: report.latitude,
          locationLng: report.longitude,
          aiInterpretation: aiInterpretation ? aiInterpretation as Prisma.InputJsonValue : undefined,
          sourceChannel: draft.channel,
          duplicateScore: candidates[0]?.matchScore,
          evidence: {
            create: {
              kind: "before",
              url: report.evidence.url,
              publicId: report.evidence.publicId,
              uploaderId: user.id,
              gpsLat: report.evidence.latitude,
              gpsLng: report.evidence.longitude,
              capturedAt: new Date(report.evidence.capturedAt),
              checks: { gpsWithin100m: true, captureTimeNotFuture: true, cloudinaryHost: true },
            },
          },
        },
        select: { id: true },
      });

      if (draft.externalId) {
        await db.channelLink.upsert({
          where: { channel_externalId: { channel: draft.channel, externalId: draft.externalId } },
          create: { channel: draft.channel, externalId: draft.externalId, userId: user.id },
          update: { userId: user.id, linkedAt: new Date() },
        });
      }

      await db.case.update({
        where: { id: draft.caseId },
        data: {
          typeKey: report.typeKey,
          summary: report.description,
          locationLat: report.latitude,
          locationLng: report.longitude,
          priority: routing?.priority ?? "normal",
          departmentId: routing?.departmentId ?? null,
          wardId: routing?.wardId ?? null,
          slaDueAt: routing?.slaDueAt ?? null,
        },
      });
      await db.draft.update({ where: { id: draft.id }, data: { status: "CLAIMED", claimedAt: new Date(), payload: {} } });
      await transitionInTransaction(caseTransactionFromPrisma(tx), {
        caseId: draft.caseId,
        toStatus: "NEW",
        actor: input.actor,
        reason: "Citizen authenticated and confirmed the report",
        operation: "draft_claim",
      });
      return { expired: false as const, caseId: draft.caseId, reportId: reportRecord.id, possibleDuplicates: candidates };
    });

    if (result.expired) {
      throw new CaseTransitionError(410, "DRAFT_EXPIRED", "Draft expired before it could be claimed");
    }
    return result;
  }

  async findDuplicateCandidates(input: { draftId: string; claimToken: string }) {
    const db = this.client as unknown as PhaseOneTx;
    const draft = await db.draft.findUnique({ where: { id: input.draftId }, select: { id: true, claimTokenHash: true, expiresAt: true, status: true, payload: true, caseId: true } });
    if (!draft || !safeTokenMatch(input.claimToken, draft.claimTokenHash)) throw new CaseTransitionError(404, "DRAFT_NOT_FOUND", "Draft not found");
    if (draft.status !== "OPEN") throw new CaseTransitionError(409, "DRAFT_NOT_OPEN", "Draft is no longer available for duplicate check");
    if (draft.expiresAt <= new Date()) throw new CaseTransitionError(410, "DRAFT_EXPIRED", "Draft expired before duplicate check");
    const parsed = reportSubmissionSchema.safeParse(draft.payload);
    if (!parsed.success) throw new CaseTransitionError(422, "REPORT_INCOMPLETE", "Add a category, description and GPS pin before checking for similar reports");
    return duplicateCandidates(db, parsed.data, draft.caseId);
  }

  async beginBotDraft(channel: "TELEGRAM" | "WHATSAPP", externalId: string) {
    const db = this.client as unknown as PhaseOneTx;
    const open = await db.draft.findFirst({ where: { channel, externalId, status: "OPEN", expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" }, select: { id: true } });
    if (open) {
      await db.draft.update({ where: { id: open.id }, data: { payload: {} } });
      return { id: open.id };
    }
    const created = await this.create({ channel: channel === "TELEGRAM" ? "telegram" : "whatsapp", externalId, payload: {} });
    return { id: created.id };
  }

  async getBotDraft(channel: "TELEGRAM" | "WHATSAPP", externalId: string) {
    const db = this.client as unknown as PhaseOneTx;
    const draft = await db.draft.findFirst({ where: { channel, externalId, status: "OPEN", expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" }, select: { id: true, payload: true, expiresAt: true } });
    return draft ? { ...draft, payload: draft.payload as Record<string, unknown> } : null;
  }

  async updateBotDraft(channel: "TELEGRAM" | "WHATSAPP", externalId: string, payload: Record<string, unknown>) {
    const db = this.client as unknown as PhaseOneTx;
    const draft = await db.draft.findFirst({ where: { channel, externalId, status: "OPEN", expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" }, select: { id: true } });
    if (!draft) throw new CaseTransitionError(410, "DRAFT_EXPIRED", "Report draft expired; send start to begin again");
    await db.draft.update({ where: { id: draft.id }, data: { payload: payload as Prisma.InputJsonValue } });
    return { id: draft.id };
  }

  async findBotDuplicateCandidates(channel: "TELEGRAM" | "WHATSAPP", externalId: string) {
    const db = this.client as unknown as PhaseOneTx;
    const draft = await db.draft.findFirst({ where: { channel, externalId, status: "OPEN", expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" }, select: { caseId: true, payload: true } });
    if (!draft) throw new CaseTransitionError(410, "DRAFT_EXPIRED", "Report draft expired; send start to begin again");
    const parsed = reportSubmissionSchema.safeParse(draft.payload);
    if (!parsed.success) throw new CaseTransitionError(422, "REPORT_INCOMPLETE", "Telegram report is incomplete");
    return duplicateCandidates(db, parsed.data, draft.caseId);
  }

  async validateTelegramDraftForSubmission(externalId: string) {
    const draft = await this.getBotDraft("TELEGRAM", externalId);
    if (!draft) throw new CaseTransitionError(410, "DRAFT_EXPIRED", "Report draft expired; send /start to begin again");
    const parsed = reportSubmissionSchema.safeParse(draft.payload);
    if (!parsed.success) throw new CaseTransitionError(422, "REPORT_INCOMPLETE", "The Telegram report needs a category, description, location, and photo");
    if (!this.routing) throw new CaseTransitionError(503, "ROUTING_NOT_CONFIGURED", "Report routing is unavailable; ask the main admin to configure it");
    const report = parsed.data;
    await this.routing.resolve({ typeKey: report.typeKey, description: report.description, latitude: report.latitude, longitude: report.longitude });
  }

  async getTelegramReportTypes() {
    if (!this.routing) return [];
    const { reportTypes } = await this.routing.getConfiguration();
    return reportTypes.map(({ key, label }) => ({ key, label }));
  }

  async findLinkedCaseStatus(channel: "TELEGRAM" | "WHATSAPP", externalId: string, requestedId: string) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestedId)) return null;
    const link = await this.client.channelLink.findUnique({
      where: { channel_externalId: { channel: channelToPrisma[channel === "TELEGRAM" ? "telegram" : "whatsapp"], externalId } },
      select: { userId: true },
    });
    if (!link) return null;
    const report = await this.client.report.findFirst({
      where: { reporterId: link.userId, OR: [{ id: requestedId }, { caseId: requestedId }] },
      select: { id: true, caseId: true, case: { select: { status: true, typeKey: true, updatedAt: true } } },
    });
    return report ? { reportId: report.id, caseId: report.caseId, status: report.case.status, category: report.case.typeKey, updatedAt: report.case.updatedAt } : null;
  }

  beginTelegramDraft(externalId: string) { return this.beginBotDraft("TELEGRAM", externalId); }
  getTelegramDraft(externalId: string) { return this.getBotDraft("TELEGRAM", externalId); }
  updateTelegramDraft(externalId: string, payload: Record<string, unknown>) { return this.updateBotDraft("TELEGRAM", externalId, payload); }
  findTelegramDuplicateCandidates(externalId: string) { return this.findBotDuplicateCandidates("TELEGRAM", externalId); }

  async expireDue(now = new Date()) {
    const due = await this.client.draft.findMany({
      where: { status: "OPEN", expiresAt: { lte: now } },
      select: { id: true, caseId: true },
      take: 500,
    });
    let expired = 0;
    for (const draft of due) {
      const wasExpired = await this.client.$transaction(async (tx) => {
        const db = tx as unknown as PhaseOneTx;
        const claimed = await db.draft.updateMany({
          where: { id: draft.id, status: "OPEN", expiresAt: { lte: now } },
          data: { status: "EXPIRED", payload: {} },
        });
        if (claimed.count === 0) return false;
        await transitionInTransaction(caseTransactionFromPrisma(tx), {
          caseId: draft.caseId,
          toStatus: "EXPIRED",
          actor: { id: null, role: "system" },
          reason: "Draft expired before authentication",
        });
        return true;
      });
      if (wasExpired) expired += 1;
    }
    return expired;
  }
}
