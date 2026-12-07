import type { PrismaClient } from "../../generated/prisma/client.js";
import type { CaseActor } from "./case-transition.js";
import { CaseTransitionError } from "./case-transition.js";

export class CitizenReportReadService {
  constructor(private readonly client: PrismaClient) {}

  async assertResolutionConfirmationOpen(caseId: string, citizenId: string) {
    const record = await this.client.case.findUnique({ where: { id: caseId }, select: { status: true, reports: { select: { reporterId: true } } } });
    if (!record || !record.reports.some((report) => report.reporterId === citizenId)) throw new CaseTransitionError(404, "CASE_NOT_FOUND", "Case not found");
    if (record.status !== "RESOLVED") throw new CaseTransitionError(409, "CASE_NOT_AWAITING_CONFIRMATION", "Only a resolved case can be confirmed");
    const [resolution, priorConfirmation] = await Promise.all([
      this.client.auditLog.findMany({ where: { caseId, action: "STATUS_TRANSITION" }, orderBy: { createdAt: "desc" }, take: 20, select: { after: true, createdAt: true } }),
      this.client.auditLog.findFirst({ where: { caseId, actorId: citizenId, action: "CITIZEN_FIX_CONFIRMED" }, select: { id: true } }),
    ]);
    if (priorConfirmation) throw new CaseTransitionError(409, "FIX_ALREADY_CONFIRMED", "You have already responded to the fix confirmation");
    const resolvedAt = resolution.find((entry) => Boolean(entry.after && typeof entry.after === "object" && !Array.isArray(entry.after) && (entry.after as { status?: unknown }).status === "RESOLVED"))?.createdAt;
    if (!resolvedAt) throw new CaseTransitionError(409, "RESOLUTION_TIME_MISSING", "The case resolution time could not be verified");
    if (Date.now() - resolvedAt.getTime() > 72 * 60 * 60 * 1000) throw new CaseTransitionError(410, "CONFIRMATION_WINDOW_CLOSED", "The 72-hour confirmation window has closed");
  }

  async confirmFix(caseId: string, citizenId: string) {
    await this.assertResolutionConfirmationOpen(caseId, citizenId);
    return this.client.$transaction(async (tx) => {
      const record = await tx.case.findUnique({ where: { id: caseId }, select: { status: true } });
      if (!record || record.status !== "RESOLVED") throw new CaseTransitionError(409, "CASE_NOT_AWAITING_CONFIRMATION", "This case is no longer awaiting confirmation");
      const existing = await tx.auditLog.findFirst({ where: { caseId, actorId: citizenId, action: "CITIZEN_FIX_CONFIRMED" }, select: { id: true } });
      if (existing) throw new CaseTransitionError(409, "FIX_ALREADY_CONFIRMED", "You have already responded to the fix confirmation");
      await tx.auditLog.create({
        data: {
          caseId, actorId: citizenId, actorRole: "CITIZEN", action: "CITIZEN_FIX_CONFIRMED",
          before: { status: "RESOLVED" }, after: { status: "RESOLVED", confirmation: "FIXED" },
          reason: "Citizen confirmed the reported issue is fixed",
        },
      });
      return { caseId, status: "RESOLVED" as const, confirmation: "FIXED" as const };
    });
  }

  async listMine(input: { userId: string; page: number; limit: number }) {
    const where = { reporterId: input.userId };
    const [total, reports] = await Promise.all([
      this.client.report.count({ where }),
      this.client.report.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (input.page - 1) * input.limit,
        take: input.limit,
        select: {
          id: true,
          description: true,
          sourceChannel: true,
          createdAt: true,
          case: {
            select: {
              id: true,
              status: true,
              typeKey: true,
              priority: true,
              wardId: true,
              departmentId: true,
              slaDueAt: true,
              updatedAt: true,
            },
          },
        },
      }),
    ]);
    return { items: reports, page: input.page, limit: input.limit, total };
  }

  async getCase(caseId: string, actor: CaseActor): Promise<Record<string, unknown> | null> {
    if (!actor.id) return null;
    const record = await this.client.case.findUnique({
      where: { id: caseId },
      select: {
        id: true,
        status: true,
        mergedIntoId: true,
        typeKey: true,
        priority: true,
        locationLat: true,
        locationLng: true,
        wardId: true,
        departmentId: true,
        assigneeId: true,
        assignedWorkerId: true,
        assignedWorkerName: true,
        summary: true,
        linkedCount: true,
        reopenCount: true,
        slaDueAt: true,
        createdAt: true,
        updatedAt: true,
        reports: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            reporterId: true,
            description: true,
            aiInterpretation: true,
            sourceChannel: true,
            createdAt: true,
            evidence: {
              select: { id: true, kind: true, url: true, gpsLat: true, gpsLng: true, capturedAt: true, checks: true },
              orderBy: { createdAt: "asc" },
            },
            caseLinks: {
              where: { splitAt: null },
              orderBy: { linkedAt: "desc" },
              take: 1,
              select: { matchScore: true, linkedAt: true },
            },
          },
        },
        resolutionProofs: {
          orderBy: { createdAt: "desc" },
          select: { id: true, url: true, gpsLat: true, gpsLng: true, capturedAt: true, notes: true, decision: true, reviewedAt: true, reviewReason: true, aiAssessment: true },
        },
        auditLogs: {
          orderBy: { createdAt: "asc" },
          select: { action: true, before: true, after: true, reason: true, actorRole: true, createdAt: true },
        },
      },
    });
    if (!record) return null;
    if (record.status === "MERGED" && record.mergedIntoId) return this.getCase(record.mergedIntoId, actor);

    let authorized = actor.role === "admin";
    if (actor.role === "citizen") authorized = record.reports.some((report) => report.reporterId === actor.id);
    if (actor.role === "officer" || actor.role === "supervisor") {
      const user = await this.client.user.findUnique({ where: { id: actor.id }, select: { departmentId: true } });
      authorized = record.assigneeId === actor.id || Boolean(user?.departmentId && user.departmentId === record.departmentId);
    }
    if (actor.role === "ward_admin") {
      const assignment = record.wardId ? await this.client.userWardAssignment.findUnique({ where: { userId_wardId: { userId: actor.id, wardId: record.wardId } }, select: { userId: true } }) : null;
      authorized = record.assigneeId === actor.id && Boolean(assignment);
    }
    if (actor.role === "worker") authorized = record.assignedWorkerId === actor.id;
    if (!authorized) return null;

    return {
      ...record,
      reports: record.reports.map(({ reporterId: _reporterId, caseLinks, ...report }) => ({ ...report, activeLink: caseLinks[0] ?? null })),
    };
  }

  async getBeforeEvidence(caseId: string, actor: CaseActor) {
    const details = await this.getCase(caseId, actor) as {
      reports?: Array<{ description?: string; evidence?: Array<{ url?: string }> }>;
    } | null;
    if (!details) return null;
    for (const report of details.reports ?? []) {
      const beforeUrl = report.evidence?.[0]?.url;
      if (beforeUrl) return { beforeUrl, issueDescription: report.description ?? "Civic issue" };
    }
    return null;
  }
}
