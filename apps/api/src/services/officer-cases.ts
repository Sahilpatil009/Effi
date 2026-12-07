import type { Role, CaseStatus } from "@effi/shared";
import type { PrismaClient, Prisma } from "../../generated/prisma/client.js";
import { CaseStatus as PrismaCaseStatus } from "../../generated/prisma/enums.js";
import { CaseTransitionError, type CaseTransitionService, transitionInTransaction } from "./case-transition.js";
import { caseTransactionFromPrisma } from "../db/prisma.js";

const roleToDb = { citizen: "CITIZEN", officer: "OFFICER", supervisor: "SUPERVISOR", ward_admin: "WARD_ADMIN", worker: "WORKER", admin: "ADMIN", system: "SYSTEM" } as const;
const mergeableStatuses = ["NEW", "NEEDS_INFO", "ASSIGNED", "UNDER_INSPECTION", "REOPENED"] as const;

function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number) {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const dLat = radians(lat2 - lat1), dLng = radians(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export class OfficerCaseService {
  constructor(private readonly client: PrismaClient, private readonly caseService: CaseTransitionService) {}

  async listQueue(input: { actorId: string; role: Role; status?: CaseStatus; page: number; limit: number }) {
    this.assertStaff(input.role);
    const departmentId = input.role === "admin" ? undefined : await this.getDepartment(input.actorId);
    const where: Prisma.CaseWhereInput = {
      status: input.status ? input.status as PrismaCaseStatus : { notIn: ["DRAFT", "EXPIRED", "MERGED"] },
      departmentId,
    };
    const [total, items] = await Promise.all([
      this.client.case.count({ where }),
      this.client.case.findMany({
        where,
        orderBy: [{ slaDueAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
        skip: (input.page - 1) * input.limit,
        take: input.limit,
        select: {
          id: true, status: true, typeKey: true, priority: true, summary: true, wardId: true,
          departmentId: true, assigneeId: true, slaDueAt: true, createdAt: true, updatedAt: true,
          reports: {
            orderBy: { createdAt: "asc" }, take: 1,
            select: { description: true, sourceChannel: true, createdAt: true, evidence: { select: { url: true } } },
          },
        },
      }),
    ]);
    return { items, total, page: input.page, limit: input.limit };
  }

  async assignToSelf(caseId: string, actor: { id: string; role: Role }, reason: string) {
    this.assertStaff(actor.role);
    return this.client.$transaction(async (tx) => {
      const caseRecord = await tx.case.findUnique({ where: { id: caseId }, select: { id: true, status: true, departmentId: true, assigneeId: true } });
      if (!caseRecord) throw new CaseTransitionError(404, "CASE_NOT_FOUND", "Case not found");
      await this.assertDepartmentAccess(actor, caseRecord.departmentId);
      if (!["NEW", "REOPENED", "ASSIGNED"].includes(caseRecord.status)) throw new CaseTransitionError(409, "CASE_NOT_ASSIGNABLE", "This case cannot be assigned in its current status");
      if (caseRecord.assigneeId && caseRecord.assigneeId !== actor.id) throw new CaseTransitionError(409, "CASE_ALREADY_ASSIGNED", "This case is already assigned to another officer");
      const assignee = await tx.user.findUnique({ where: { id: actor.id }, select: { id: true, role: true, departmentId: true } });
      if (!assignee || assignee.role !== "OFFICER") throw new CaseTransitionError(403, "OFFICER_REQUIRED", "Only an officer can take a case");
      if (assignee.departmentId !== caseRecord.departmentId) throw new CaseTransitionError(403, "DEPARTMENT_MISMATCH", "You can only take cases assigned to your department");
      if (caseRecord.assigneeId === actor.id && caseRecord.status === "ASSIGNED") return { caseId, status: caseRecord.status, statusChanged: false };

      await tx.case.update({ where: { id: caseId }, data: { assigneeId: actor.id } });
      await tx.auditLog.create({
        data: {
          caseId, actorId: actor.id, actorRole: roleToDb[actor.role], action: "CASE_ASSIGNED",
          before: { assigneeId: caseRecord.assigneeId }, after: { assigneeId: actor.id }, reason,
        },
      });
      let status = caseRecord.status;
      let statusChanged = false;
      if (status === "NEW" || status === "REOPENED") {
        const transition = await transitionInTransaction(caseTransactionFromPrisma(tx), {
          caseId, toStatus: "ASSIGNED", actor, reason: "Case assigned to the responsible officer",
        });
        status = transition.toStatus;
        statusChanged = true;
      }
      return { caseId, status, statusChanged };
    });
  }

  async transitionInDepartment(caseId: string, actor: { id: string; role: Role }, toStatus: CaseStatus, reason: string) {
    this.assertStaff(actor.role);
    const caseRecord = await this.client.case.findUnique({ where: { id: caseId }, select: { id: true, status: true, departmentId: true, assigneeId: true } });
    if (!caseRecord) throw new CaseTransitionError(404, "CASE_NOT_FOUND", "Case not found");
    await this.assertDepartmentAccess(actor, caseRecord.departmentId);
    const canAskForInfoBeforeAssignment = toStatus === "NEEDS_INFO" && caseRecord.status === "NEW";
    if (actor.role === "officer" && caseRecord.assigneeId !== actor.id && !canAskForInfoBeforeAssignment) throw new CaseTransitionError(403, "CASE_NOT_ASSIGNED_TO_YOU", "Take or receive this case before updating it");
    return this.caseService.transition({ caseId, toStatus, actor, reason });
  }

  async assertResolutionProofAccess(caseId: string, actor: { id: string; role: Role }, action: "submit" | "review") {
    this.assertStaff(actor.role);
    const record = await this.client.case.findUnique({ where: { id: caseId }, select: { departmentId: true, assigneeId: true, wardId: true } });
    if (!record) throw new CaseTransitionError(404, "CASE_NOT_FOUND", "Case not found");
    await this.assertDepartmentAccess(actor, record.departmentId);
    if (action === "submit" && record.wardId && actor.role !== "worker") {
      throw new CaseTransitionError(403, "WARD_WORKER_REQUIRED", "The assigned worker must submit the after-photo for a ward case");
    }
    if (action === "review" && record.wardId && actor.role !== "ward_admin") {
      throw new CaseTransitionError(403, "WARD_ADMIN_REQUIRED", "The responsible ward officer must review this ward case");
    }
    if (action === "submit" && actor.role === "officer" && record.assigneeId !== actor.id) {
      throw new CaseTransitionError(403, "CASE_NOT_ASSIGNED_TO_YOU", "Only the assigned officer can submit resolution evidence");
    }
    if (action === "review" && actor.role !== "supervisor" && actor.role !== "admin" && actor.role !== "ward_admin") {
      throw new CaseTransitionError(403, "SUPERVISOR_REQUIRED", "Only a supervisor can review resolution evidence");
    }
  }

  async splitLinkedReport(input: { caseId: string; reportId: string; actor: { id: string; role: Role }; reason: string }) {
    this.assertStaff(input.actor.role);
    return this.client.$transaction(async (tx) => {
      const link = await tx.caseLink.findFirst({
        where: { caseId: input.caseId, reportId: input.reportId, splitAt: null },
        orderBy: { linkedAt: "desc" },
        include: { case: true, report: true },
      });
      if (!link) throw new CaseTransitionError(404, "ACTIVE_LINK_NOT_FOUND", "This report is not actively linked to that case");
      const original = link.case;
      const activeStatuses = ["NEW", "NEEDS_INFO", "ASSIGNED", "UNDER_INSPECTION", "WORK_IN_PROGRESS", "RESOLUTION_PENDING_VERIFICATION", "REOPENED"];
      if (!activeStatuses.includes(original.status)) throw new CaseTransitionError(409, "CASE_NOT_SPLITTABLE", "Only an active case can be split");

      const actorRecord = await tx.user.findUnique({ where: { id: input.actor.id }, select: { role: true, departmentId: true } });
      if (!actorRecord || actorRecord.role !== roleToDb[input.actor.role]) throw new CaseTransitionError(403, "STAFF_REQUIRED", "Your staff account is not active");
      if (input.actor.role !== "admin" && (!original.departmentId || actorRecord.departmentId !== original.departmentId)) {
        throw new CaseTransitionError(403, "DEPARTMENT_ACCESS_REQUIRED", "This case belongs to another department");
      }
      if (input.actor.role === "officer" && original.assigneeId !== input.actor.id) throw new CaseTransitionError(403, "CASE_NOT_ASSIGNED_TO_YOU", "Only the assigned officer can split this case");

      const reservedLink = await tx.caseLink.updateMany({ where: { id: link.id, splitAt: null }, data: { splitAt: new Date() } });
      if (!reservedLink.count) throw new CaseTransitionError(409, "LINK_ALREADY_SPLIT", "This report was already split from the case");
      const reducedCount = await tx.case.updateMany({ where: { id: original.id, linkedCount: { gte: 2 } }, data: { linkedCount: { decrement: 1 } } });
      if (!reducedCount.count) throw new CaseTransitionError(409, "LINK_COUNT_INVALID", "The case link count is inconsistent; no changes were made");

      const newCase = await tx.case.create({
        data: {
          typeKey: original.typeKey,
          status: "DRAFT",
          priority: original.priority,
          locationLat: link.report.locationLat,
          locationLng: link.report.locationLng,
          wardId: original.wardId,
          departmentId: original.departmentId,
          assigneeId: original.assigneeId,
          summary: link.report.description,
          slaDueAt: original.slaDueAt,
        },
        select: { id: true },
      });
      await tx.report.update({ where: { id: link.reportId }, data: { caseId: newCase.id } });
      await tx.auditLog.create({
        data: {
          caseId: original.id, actorId: input.actor.id, actorRole: roleToDb[input.actor.role], action: "REPORT_SPLIT",
          before: { reportId: link.reportId, linkedCount: original.linkedCount, newCaseId: null },
          after: { reportId: link.reportId, linkedCount: original.linkedCount - 1, newCaseId: newCase.id },
          reason: input.reason,
        },
      });
      await transitionInTransaction(caseTransactionFromPrisma(tx), {
        caseId: newCase.id,
        toStatus: "NEW",
        actor: input.actor,
        reason: input.reason,
        operation: "case_split",
      });
      return { originalCaseId: original.id, newCaseId: newCase.id, reportId: link.reportId, status: "NEW" as const };
    });
  }

  async listMergeCandidates(caseId: string, actor: { id: string; role: Role }) {
    this.assertStaff(actor.role);
    const source = await this.client.case.findUnique({ where: { id: caseId }, select: { id: true, status: true, typeKey: true, locationLat: true, locationLng: true, departmentId: true, assigneeId: true } });
    if (!source) throw new CaseTransitionError(404, "CASE_NOT_FOUND", "Case not found");
    if (!mergeableStatuses.includes(source.status as (typeof mergeableStatuses)[number])) throw new CaseTransitionError(409, "CASE_NOT_MERGEABLE", "Only new or assigned cases can be merged");
    await this.assertDepartmentAccess(actor, source.departmentId);
    if (actor.role === "officer" && source.assigneeId !== actor.id) throw new CaseTransitionError(403, "CASE_NOT_ASSIGNED_TO_YOU", "Only the assigned officer can merge this case");
    if (!source.typeKey || source.locationLat == null || source.locationLng == null || !source.departmentId) return [];
    const latDelta = 500 / 111_000;
    const lngDelta = 500 / (111_000 * Math.max(0.01, Math.cos(source.locationLat * Math.PI / 180)));
    const candidates = await this.client.case.findMany({
      where: {
        id: { not: source.id }, typeKey: source.typeKey, departmentId: source.departmentId,
        status: { in: [...mergeableStatuses] },
        locationLat: { gte: source.locationLat - latDelta, lte: source.locationLat + latDelta },
        locationLng: { gte: source.locationLng - lngDelta, lte: source.locationLng + lngDelta },
      },
      select: { id: true, status: true, summary: true, wardId: true, locationLat: true, locationLng: true, createdAt: true },
      orderBy: { createdAt: "desc" }, take: 100,
    });
    return candidates.flatMap((candidate) => {
      if (candidate.locationLat == null || candidate.locationLng == null) return [];
      const distance = distanceMeters(source.locationLat!, source.locationLng!, candidate.locationLat, candidate.locationLng);
      if (distance > 500) return [];
      return [{ caseId: candidate.id, status: candidate.status, summary: candidate.summary, wardId: candidate.wardId, distanceMeters: Math.round(distance), createdAt: candidate.createdAt }];
    });
  }

  async mergeCases(input: { sourceCaseId: string; targetCaseId: string; actor: { id: string; role: Role }; reason: string }) {
    this.assertStaff(input.actor.role);
    if (input.sourceCaseId === input.targetCaseId) throw new CaseTransitionError(400, "SAME_CASE", "Choose a different target case");
    return this.client.$transaction(async (tx) => {
      const [source, target] = await Promise.all([
        tx.case.findUnique({ where: { id: input.sourceCaseId }, select: { id: true, status: true, typeKey: true, locationLat: true, locationLng: true, departmentId: true, assigneeId: true, linkedCount: true, priority: true, slaDueAt: true } }),
        tx.case.findUnique({ where: { id: input.targetCaseId }, select: { id: true, status: true, typeKey: true, locationLat: true, locationLng: true, departmentId: true, linkedCount: true, priority: true, slaDueAt: true } }),
      ]);
      if (!source || !target) throw new CaseTransitionError(404, "CASE_NOT_FOUND", "Source or target case was not found");
      if (!mergeableStatuses.includes(source.status as (typeof mergeableStatuses)[number]) || !mergeableStatuses.includes(target.status as (typeof mergeableStatuses)[number])) {
        throw new CaseTransitionError(409, "CASE_NOT_MERGEABLE", "Only new or assigned cases can be merged");
      }
      if (!source.typeKey || source.typeKey !== target.typeKey || !source.departmentId || source.departmentId !== target.departmentId) {
        throw new CaseTransitionError(409, "MERGE_CASE_MISMATCH", "Cases must have the same category and department");
      }
      if (source.locationLat == null || source.locationLng == null || target.locationLat == null || target.locationLng == null || distanceMeters(source.locationLat, source.locationLng, target.locationLat, target.locationLng) > 500) {
        throw new CaseTransitionError(409, "MERGE_CASE_TOO_FAR", "Cases must be within 500 meters of each other");
      }
      const actorRecord = await tx.user.findUnique({ where: { id: input.actor.id }, select: { role: true, departmentId: true } });
      if (!actorRecord || actorRecord.role !== roleToDb[input.actor.role]) throw new CaseTransitionError(403, "STAFF_REQUIRED", "Your staff account is not active");
      if (input.actor.role !== "admin" && actorRecord.departmentId !== source.departmentId) throw new CaseTransitionError(403, "DEPARTMENT_ACCESS_REQUIRED", "This case belongs to another department");
      if (input.actor.role === "officer" && source.assigneeId !== input.actor.id) throw new CaseTransitionError(403, "CASE_NOT_ASSIGNED_TO_YOU", "Only the assigned officer can merge this case");
      const reports = await tx.report.findMany({ where: { caseId: source.id }, select: { id: true } });
      if (!reports.length) throw new CaseTransitionError(409, "CASE_HAS_NO_REPORTS", "A case without reports cannot be merged");
      const movedReportIds = reports.map((report) => report.id);
      const now = new Date();
      await tx.caseLink.updateMany({ where: { reportId: { in: movedReportIds }, caseId: source.id, splitAt: null }, data: { splitAt: now } });
      await tx.report.updateMany({ where: { id: { in: movedReportIds }, caseId: source.id }, data: { caseId: target.id } });
      const reportCount = movedReportIds.length;
      const matchScore = Math.round((1 - distanceMeters(source.locationLat, source.locationLng, target.locationLat, target.locationLng) / 500) * 100) / 100;
      await tx.caseLink.createMany({ data: movedReportIds.map((reportId) => ({ reportId, caseId: target.id, linkedBy: input.actor.id, matchScore, linkedAt: now })) });
      const priorityRank: Record<string, number> = { low: 0, normal: 1, high: 2, urgent: 3 };
      const priority = (priorityRank[source.priority] ?? 1) > (priorityRank[target.priority] ?? 1) ? source.priority : target.priority;
      const slaDueAt = !target.slaDueAt || (source.slaDueAt && source.slaDueAt < target.slaDueAt) ? source.slaDueAt : target.slaDueAt;
      await tx.case.update({ where: { id: target.id }, data: { linkedCount: { increment: reportCount }, priority, slaDueAt } });
      await tx.case.update({ where: { id: source.id }, data: { mergedIntoId: target.id, linkedCount: 0 } });
      await tx.auditLog.createMany({ data: [
        { caseId: source.id, actorId: input.actor.id, actorRole: roleToDb[input.actor.role], action: "CASE_MERGED", before: { mergedIntoId: null, linkedCount: source.linkedCount }, after: { mergedIntoId: target.id, linkedCount: 0, targetCaseId: target.id }, reason: input.reason },
        { caseId: target.id, actorId: input.actor.id, actorRole: roleToDb[input.actor.role], action: "CASES_MERGED", before: { linkedCount: target.linkedCount }, after: { linkedCount: target.linkedCount + reportCount, sourceCaseId: source.id, movedReports: reportCount, matchScore }, reason: input.reason },
      ] });
      await transitionInTransaction(caseTransactionFromPrisma(tx), { caseId: source.id, toStatus: "MERGED", actor: input.actor, reason: input.reason, operation: "case_merge" });
      return { sourceCaseId: source.id, targetCaseId: target.id, movedReports: reportCount, status: "MERGED" as const, targetStatus: target.status as CaseStatus };
    });
  }

  private assertStaff(role: Role) {
    if (role !== "officer" && role !== "supervisor" && role !== "admin") throw new CaseTransitionError(403, "STAFF_REQUIRED", "Staff access is required");
  }

  private async getDepartment(actorId: string) {
    const user = await this.client.user.findUnique({ where: { id: actorId }, select: { departmentId: true } });
    if (!user?.departmentId) throw new CaseTransitionError(403, "DEPARTMENT_REQUIRED", "Your staff account must be assigned to a department");
    return user.departmentId;
  }

  private async assertDepartmentAccess(actor: { id: string; role: Role }, departmentId: string | null) {
    if (actor.role === "admin") return;
    const department = await this.getDepartment(actor.id);
    if (!departmentId || department !== departmentId) throw new CaseTransitionError(403, "DEPARTMENT_ACCESS_REQUIRED", "This case belongs to another department");
  }
}
