import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../generated/prisma/client.js";
import { WorkerCaseService } from "../src/services/worker-cases.js";

describe("WorkerCaseService", () => {
  it("lists only cases assigned to the signed-in worker", async () => {
    const workerId = randomUUID();
    const findMany = vi.fn().mockResolvedValue([]);
    const client = {
      user: { findUnique: vi.fn().mockResolvedValue({ id: workerId, role: "WORKER", name: "Field worker" }) },
      case: { findMany },
    } as unknown as PrismaClient;
    const service = new WorkerCaseService(client);

    const result = await service.getDashboard(workerId);

    expect(result.worker.name).toBe("Field worker");
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { assignedWorkerId: workerId, status: { in: ["ASSIGNED", "UNDER_INSPECTION", "WORK_IN_PROGRESS", "RESOLUTION_PENDING_VERIFICATION", "RESOLVED"] } },
    }));
  });

  it("allows photo submission only by the assigned worker while work is in progress", async () => {
    const workerId = randomUUID();
    const caseId = randomUUID();
    const findUnique = vi.fn().mockResolvedValue({ id: caseId, status: "WORK_IN_PROGRESS", assignedWorkerId: workerId });
    const client = { case: { findUnique } } as unknown as PrismaClient;
    const service = new WorkerCaseService(client);

    await expect(service.assertAssignedCase(workerId, caseId)).resolves.toMatchObject({ id: caseId });
    await expect(service.assertAssignedCase(randomUUID(), caseId)).rejects.toMatchObject({ code: "WORKER_CASE_ACCESS_REQUIRED" });

    findUnique.mockResolvedValue({ id: caseId, status: "ASSIGNED", assignedWorkerId: workerId });
    await expect(service.assertAssignedCase(workerId, caseId)).rejects.toMatchObject({ code: "CASE_NOT_IN_PROGRESS" });
  });
});
