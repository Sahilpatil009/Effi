import type { PrismaClient } from "../../generated/prisma/client.js";

const activeStatuses = ["NEW", "NEEDS_INFO", "ASSIGNED", "UNDER_INSPECTION", "WORK_IN_PROGRESS", "RESOLUTION_PENDING_VERIFICATION", "REOPENED"] as const;
const escalationTargets = ["officer", "supervisor", "department_head"] as const;

export class SlaEscalationService {
  constructor(private readonly client: PrismaClient) {}

  listAdminAlerts() {
    return this.client.case.findMany({
      where: { status: { in: [...activeStatuses] }, slaLevel: { gt: 0 } },
      orderBy: [{ escalatedAt: { sort: "desc", nulls: "last" } }, { slaDueAt: { sort: "asc", nulls: "last" } }],
      take: 100,
      select: { id: true, wardId: true, status: true, typeKey: true, priority: true, summary: true, assignedWorkerName: true, slaLevel: true, escalatedAt: true, slaDueAt: true, createdAt: true },
    });
  }

  async escalateOverdue(now = new Date()) {
    const dueCases = await this.client.case.findMany({
      where: { status: { in: [...activeStatuses] }, slaDueAt: { lte: now } },
      select: { id: true, status: true, slaDueAt: true, slaLevel: true, typeKey: true },
      orderBy: { slaDueAt: "asc" },
      take: 100,
    });
    let escalated = 0;
    for (const record of dueCases) {
      const nextLevel = Math.min(record.slaLevel + 1, escalationTargets.length);
      const type = record.typeKey ? await this.client.reportType.findUnique({ where: { key: record.typeKey }, select: { slaHours: true } }) : null;
      const intervalHours = type?.slaHours ?? 24;
      const nextDueAt = nextLevel < escalationTargets.length ? new Date(now.getTime() + intervalHours * 60 * 60 * 1000) : null;
      await this.client.$transaction(async (tx) => {
        const claimed = await tx.case.updateMany({
          where: { id: record.id, status: { in: [...activeStatuses] }, slaLevel: record.slaLevel, slaDueAt: { lte: now } },
          data: { slaLevel: nextLevel, escalatedAt: now, slaDueAt: nextDueAt },
        });
        if (!claimed.count) return;
        await tx.auditLog.create({
          data: {
            caseId: record.id,
            actorRole: "SYSTEM",
            action: "SLA_ESCALATED",
            before: { status: record.status, slaLevel: record.slaLevel, slaDueAt: record.slaDueAt?.toISOString() ?? null },
            after: { status: record.status, slaLevel: nextLevel, escalatedTo: escalationTargets[nextLevel - 1], slaDueAt: nextDueAt?.toISOString() ?? null },
            reason: "Case exceeded its configured response or resolution deadline",
          },
        });
        escalated += 1;
      });
    }
    return escalated;
  }
}
