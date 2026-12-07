import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import type { CaseStatus } from "@effi/shared";
import { CaseTransitionError, transitionInTransaction } from "./case-transition.js";
import { caseTransactionFromPrisma } from "../db/prisma.js";

export type WardAdminInput = { name: string; phone: string; wardIds: string[] };

export class WardAdminService {
  constructor(private readonly client: PrismaClient) {}

  async assignWorker(input: { caseId: string; actorId: string; workerName: string; workerPhone: string }) {
    return this.client.$transaction(async (tx) => {
      const record = await tx.case.findUnique({ where: { id: input.caseId }, select: { id: true, status: true, wardId: true, assigneeId: true, assignedWorkerName: true } });
      if (!record) throw new CaseTransitionError(404, "CASE_NOT_FOUND", "Case not found");
      await this.assertWardAccess(tx, input.actorId, record.wardId);
      if (!["NEW", "REOPENED", "ASSIGNED", "UNDER_INSPECTION", "WORK_IN_PROGRESS"].includes(record.status)) throw new CaseTransitionError(409, "WORK_NOT_ASSIGNABLE", "A worker can only be assigned while the case is active and before completion review");
      if (record.assigneeId && record.assigneeId !== input.actorId) throw new CaseTransitionError(409, "CASE_OWNED_BY_ANOTHER_WARD_OFFICER", "Another ward officer is already responsible for this case");
      const existingWorker = await tx.user.findUnique({ where: { phone: input.workerPhone }, select: { id: true, role: true } });
      if (existingWorker && existingWorker.role !== "WORKER") throw new CaseTransitionError(409, "WORKER_PHONE_IN_USE", "This phone already belongs to a different Effi account; use a worker phone not registered to another role");
      const worker = await tx.user.upsert({
        where: { phone: input.workerPhone },
        create: { phone: input.workerPhone, name: input.workerName, role: "WORKER" },
        update: { name: input.workerName },
        select: { id: true },
      });
      const now = new Date();
      await tx.case.update({ where: { id: record.id }, data: { assigneeId: input.actorId, assignedWorkerId: worker.id, assignedWorkerName: input.workerName, assignedWorkerPhone: input.workerPhone, assignedWorkerAt: now } });
      await tx.auditLog.create({
        data: {
          caseId: record.id, actorId: input.actorId, actorRole: "WARD_ADMIN", action: "WORKER_ASSIGNED",
          before: { workerName: record.assignedWorkerName }, after: { workerName: input.workerName },
          reason: "Ward officer assigned a worker to the case",
        },
      });
      if (record.status === "NEW" || record.status === "REOPENED") {
        return transitionInTransaction(caseTransactionFromPrisma(tx), {
          caseId: record.id, toStatus: "ASSIGNED", actor: { id: input.actorId, role: "ward_admin" }, reason: `Assigned to ${input.workerName}`,
        });
      }
      return { id: record.id, fromStatus: "ASSIGNED" as const, toStatus: "ASSIGNED" as const };
    });
  }

  async assertAssignedCase(actorId: string, caseId: string) {
    const record = await this.client.case.findUnique({ where: { id: caseId }, select: { id: true, status: true, wardId: true, assigneeId: true } });
    if (!record) throw new CaseTransitionError(404, "CASE_NOT_FOUND", "Case not found");
    if (record.assigneeId !== actorId) throw new CaseTransitionError(403, "CASE_NOT_ASSIGNED_TO_YOU", "Only the ward officer responsible for this case can update it");
    await this.assertWardAccess(this.client, actorId, record.wardId);
    return record;
  }

  async transitionAssignedCase(caseId: string, actorId: string, toStatus: CaseStatus, reason: string) {
    return this.client.$transaction(async (tx) => {
      const record = await tx.case.findUnique({ where: { id: caseId }, select: { id: true, status: true, wardId: true, assigneeId: true, assignedWorkerName: true } });
      if (!record) throw new CaseTransitionError(404, "CASE_NOT_FOUND", "Case not found");
      if (record.assigneeId !== actorId) throw new CaseTransitionError(403, "CASE_NOT_ASSIGNED_TO_YOU", "Only the ward officer responsible for this case can update it");
      await this.assertWardAccess(tx, actorId, record.wardId);
      if (!record.assignedWorkerName) throw new CaseTransitionError(409, "WORKER_ASSIGNMENT_REQUIRED", "Assign a worker before starting inspection or work");
      if (![["ASSIGNED", "UNDER_INSPECTION"], ["UNDER_INSPECTION", "WORK_IN_PROGRESS"]].some(([from, to]) => from === record.status && to === toStatus)) {
        throw new CaseTransitionError(403, "WARD_WORKFLOW_TRANSITION_REQUIRED", "Ward officers can start inspection or work only on their assigned cases");
      }
      return transitionInTransaction(caseTransactionFromPrisma(tx), { caseId, toStatus, actor: { id: actorId, role: "ward_admin" }, reason });
    });
  }

  private async assertWardAccess(db: PrismaClient | Prisma.TransactionClient, userId: string, wardId: string | null) {
    if (!wardId) throw new CaseTransitionError(403, "WARD_REQUIRED", "This case does not have a ward assigned");
    const assignment = await db.userWardAssignment.findUnique({ where: { userId_wardId: { userId, wardId } }, select: { userId: true } });
    if (!assignment) throw new CaseTransitionError(403, "WARD_ACCESS_REQUIRED", "This case is outside your assigned wards");
  }

  async listWardAdmins() {
    const users = await this.client.user.findMany({
      where: { role: "WARD_ADMIN" },
      orderBy: [{ name: "asc" }, { phone: "asc" }],
      select: { id: true, name: true, phone: true, wardAssignments: { select: { wardId: true }, orderBy: { wardId: "asc" } } },
    });
    return users.map(({ wardAssignments, ...user }) => ({ ...user, wardIds: wardAssignments.map(({ wardId }) => wardId) }));
  }

  async assignWardAdmin(input: WardAdminInput) {
    const wardIds = [...new Set(input.wardIds)];
    if (!wardIds.length) throw new CaseTransitionError(422, "WARD_REQUIRED", "Select at least one ward");
    const wards = await this.client.serviceArea.findMany({ where: { wardId: { in: wardIds } }, select: { wardId: true } });
    if (wards.length !== wardIds.length) throw new CaseTransitionError(422, "WARD_NOT_CONFIGURED", "One or more selected wards are not configured service areas");
    const existing = await this.client.user.findUnique({ where: { phone: input.phone }, select: { role: true } });
    if (existing && !["CITIZEN", "WARD_ADMIN"].includes(existing.role)) {
      throw new CaseTransitionError(409, "PHONE_IN_USE_BY_STAFF", "This phone belongs to another staff role. Use a citizen account phone or ask the main administrator to review it.");
    }
    return this.client.$transaction(async (tx) => {
      const user = await tx.user.upsert({
        where: { phone: input.phone },
        create: { phone: input.phone, name: input.name, role: "WARD_ADMIN" },
        update: { name: input.name, role: "WARD_ADMIN" },
        select: { id: true, name: true, phone: true },
      });
      await tx.userWardAssignment.deleteMany({ where: { userId: user.id } });
      await tx.userWardAssignment.createMany({ data: wardIds.map((wardId) => ({ userId: user.id, wardId })) });
      return { ...user, wardIds };
    });
  }

  async getDashboard(userId: string) {
    const assignments = await this.client.userWardAssignment.findMany({ where: { userId }, select: { wardId: true } });
    const wardIds = assignments.map(({ wardId }) => wardId);
    if (!wardIds.length) throw new CaseTransitionError(403, "WARD_ASSIGNMENT_REQUIRED", "Ask the main administrator to assign at least one ward to your account");

    const openStatuses = ["NEW", "NEEDS_INFO", "ASSIGNED", "UNDER_INSPECTION", "WORK_IN_PROGRESS", "RESOLUTION_PENDING_VERIFICATION", "REOPENED"] as const;
    const nowDate = new Date();
    const [grouped, overdue, cases] = await Promise.all([
      this.client.case.groupBy({ by: ["status"], where: { wardId: { in: wardIds }, status: { notIn: ["DRAFT", "EXPIRED", "MERGED"] } }, _count: { _all: true } }),
      this.client.case.count({ where: { wardId: { in: wardIds }, status: { in: [...openStatuses] }, slaDueAt: { lt: nowDate } } }),
      this.client.case.findMany({
        where: { wardId: { in: wardIds }, status: { notIn: ["DRAFT", "EXPIRED", "MERGED"] } },
        orderBy: [{ slaDueAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }], take: 200,
        select: { id: true, wardId: true, typeKey: true, status: true, priority: true, summary: true, assigneeId: true, assignedWorkerId: true, assignedWorkerName: true, assignedWorkerPhone: true, assignedWorkerAt: true, slaDueAt: true, createdAt: true, updatedAt: true },
      }),
    ]);
    const assigneeIds = [...new Set(cases.flatMap((item) => item.assigneeId ? [item.assigneeId] : []))];
    const staff = assigneeIds.length ? await this.client.user.findMany({ where: { id: { in: assigneeIds } }, select: { id: true, name: true, role: true } }) : [];
    const staffById = new Map(staff.map((member) => [member.id, member]));
    const now = nowDate.getTime();
    const items = cases.map((item) => {
      const elapsedDays = Math.max(0, Math.floor((now - item.createdAt.getTime()) / 86_400_000));
      const isOpen = (openStatuses as readonly string[]).includes(item.status);
      const daysOverdue = item.slaDueAt && isOpen ? Math.max(0, Math.floor((now - item.slaDueAt.getTime()) / 86_400_000)) : 0;
      const manager = item.assigneeId ? staffById.get(item.assigneeId) : undefined;
      return {
        ...item, elapsedDays, daysOverdue,
        responsibleOfficer: manager ? { name: manager.name || "Ward officer", isYou: item.assigneeId === userId } : null,
      };
    });
    return {
      wardIds,
      total: grouped.reduce((sum, row) => sum + row._count._all, 0),
      open: grouped.filter((row) => (openStatuses as readonly string[]).includes(row.status)).reduce((sum, row) => sum + row._count._all, 0),
      overdue,
      byStatus: grouped.map(({ status, _count }) => ({ status, count: _count._all })),
      items,
    };
  }
}
