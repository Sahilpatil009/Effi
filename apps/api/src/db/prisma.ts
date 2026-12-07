import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import { CaseStatus as PrismaCaseStatus, Role as PrismaRole } from "../../generated/prisma/enums.js";
import type { AuditLogDelegate } from "../../generated/prisma/models/AuditLog.js";
import type { ResolutionProofDelegate } from "../../generated/prisma/models/ResolutionProof.js";
import type { ReportDelegate } from "../../generated/prisma/models/Report.js";
import type { CaseDelegate } from "../../generated/prisma/models/Case.js";
import type { CaseStatus, Role } from "@effi/shared";
import { CaseTransitionError, type CaseStore, type CaseTransaction } from "../services/case-transition.js";

const roleToPrisma = {
  citizen: "CITIZEN",
  officer: "OFFICER",
  supervisor: "SUPERVISOR",
  ward_admin: "WARD_ADMIN",
  worker: "WORKER",
  admin: "ADMIN",
  system: "SYSTEM",
} as const satisfies Record<Role, PrismaRole>;

export function createPrismaClient(databaseUrl = process.env.DATABASE_URL) {
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  const adapter = new PrismaPg({ connectionString: databaseUrl });
  return new PrismaClient({ adapter });
}

type PhaseOneTx = Prisma.TransactionClient & { case: CaseDelegate; auditLog: AuditLogDelegate; resolutionProof: ResolutionProofDelegate; report: ReportDelegate };

function transactionAdapter(transaction: Prisma.TransactionClient): CaseTransaction {
  const tx = transaction as unknown as PhaseOneTx;
  return {
    async findCase(id) {
      const record = await tx.case.findUnique({ where: { id }, select: { id: true, status: true } });
      return record ? { id: record.id, status: record.status as CaseStatus } : null;
    },
    async updateCaseStatus(id, status) {
      await tx.case.update({ where: { id }, data: { status: status as PrismaCaseStatus } });
    },
    async appendAudit(entry) {
      await tx.auditLog.create({
        data: {
          caseId: entry.caseId,
          actorId: entry.actorId,
          actorRole: roleToPrisma[entry.actorRole],
          action: "STATUS_TRANSITION",
          before: entry.before,
          after: entry.after,
          reason: entry.reason,
        },
      });
    },
    async hasPendingResolutionProof(caseId) {
      return (await tx.resolutionProof.count({ where: { caseId, decision: "PENDING" } })) > 0;
    },
    async hasApprovedResolutionProof(caseId) {
      return (await tx.resolutionProof.count({ where: { caseId, decision: "APPROVED" } })) > 0;
    },
    async resolutionProofSubmittedBy(caseId) {
      const proof = await tx.resolutionProof.findFirst({ where: { caseId, decision: "PENDING" }, select: { submittedBy: true }, orderBy: { createdAt: "desc" } });
      return proof?.submittedBy ?? null;
    },
    async addResolutionProof(input) {
      const record = await tx.case.findUnique({ where: { id: input.caseId }, select: { locationLat: true, locationLng: true } });
      if (record?.locationLat == null || record.locationLng == null) throw new CaseTransitionError(409, "CASE_LOCATION_MISSING", "Case location is not available for proof verification");
      const rad = (n: number) => n * Math.PI / 180;
      const dLat = rad(input.latitude - record.locationLat), dLng = rad(input.longitude - record.locationLng);
      const a = Math.sin(dLat/2)**2 + Math.cos(rad(record.locationLat))*Math.cos(rad(input.latitude))*Math.sin(dLng/2)**2;
      if (6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a)) > 100) throw new CaseTransitionError(422, "EVIDENCE_LOCATION_MISMATCH", "Resolution proof GPS must be within 100 meters of the reported pin");
      if (input.capturedAt.getTime() > Date.now() + 300000) throw new CaseTransitionError(422, "EVIDENCE_CAPTURE_TIME_INVALID", "Evidence capture time cannot be in the future");
      await tx.resolutionProof.create({ data: { caseId: input.caseId, submittedBy: input.submittedBy, url: input.url, publicId: input.publicId, gpsLat: input.latitude, gpsLng: input.longitude, capturedAt: input.capturedAt, notes: input.notes, ...(input.aiAssessment ? { aiAssessment: input.aiAssessment as Prisma.InputJsonValue } : {}), decision: "PENDING" } });
    },
    async decideResolutionProof(input) {
      const updated = await tx.resolutionProof.updateMany({ where: { caseId: input.caseId, decision: "PENDING" }, data: { decision: input.decision, reviewedBy: input.reviewerId, reviewedAt: new Date(), reviewReason: input.reason } });
      if (!updated.count) throw new CaseTransitionError(409, "PROOF_NOT_PENDING", "Resolution proof was already reviewed");
    },
    async citizenOwnsCase(caseId, citizenId) {
      return (await tx.report.count({ where: { caseId, reporterId: citizenId } })) > 0;
    },
    async incrementReopenCount(caseId) {
      await tx.case.update({ where: { id: caseId }, data: { reopenCount: { increment: 1 } } });
    },
  };
}

export class PrismaCaseStore implements CaseStore {
  constructor(private readonly client: PrismaClient) {}

  transaction<T>(work: (tx: CaseTransaction) => Promise<T>) {
    return this.client.$transaction((tx) => work(transactionAdapter(tx)));
  }
}

export function caseTransactionFromPrisma(tx: Prisma.TransactionClient) {
  return transactionAdapter(tx);
}
