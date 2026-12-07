import type { PrismaClient } from "../../generated/prisma/client.js";
import { CaseTransitionError } from "./case-transition.js";

const visibleStatuses = ["ASSIGNED", "UNDER_INSPECTION", "WORK_IN_PROGRESS", "RESOLUTION_PENDING_VERIFICATION", "RESOLVED"] as const;

export class WorkerCaseService {
  constructor(private readonly client: PrismaClient) {}

  async getDashboard(workerId: string) {
    const worker = await this.client.user.findUnique({ where: { id: workerId }, select: { id: true, name: true, role: true } });
    if (!worker || worker.role !== "WORKER") throw new CaseTransitionError(403, "WORKER_ACCOUNT_REQUIRED", "This workspace is for registered field workers");
    const cases = await this.client.case.findMany({
      where: { assignedWorkerId: workerId, status: { in: [...visibleStatuses] } },
      orderBy: [{ slaDueAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
      take: 100,
      select: { id: true, wardId: true, typeKey: true, status: true, priority: true, summary: true, slaDueAt: true, createdAt: true, updatedAt: true },
    });
    return { worker: { id: worker.id, name: worker.name }, total: cases.length, items: cases };
  }

  async assertAssignedCase(workerId: string, caseId: string) {
    const record = await this.client.case.findUnique({ where: { id: caseId }, select: { id: true, status: true, assignedWorkerId: true } });
    if (!record) throw new CaseTransitionError(404, "CASE_NOT_FOUND", "Case not found");
    if (record.assignedWorkerId !== workerId) throw new CaseTransitionError(403, "WORKER_CASE_ACCESS_REQUIRED", "This case is not assigned to your worker account");
    if (record.status !== "WORK_IN_PROGRESS") throw new CaseTransitionError(409, "CASE_NOT_IN_PROGRESS", "The ward officer must start the work before you submit its after-photo");
    return record;
  }
}
