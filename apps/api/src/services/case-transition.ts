import {
  caseTransitions,
  transitionRoles,
  type CaseStatus,
  type Role,
} from "@effi/shared";
import type { ResolutionComparisonAssessment } from "./ai.js";

export type CaseActor = { id: string | null; role: Role };

export type CaseSnapshot = { id: string; status: CaseStatus };

export interface CaseTransaction {
  findCase(id: string): Promise<CaseSnapshot | null>;
  updateCaseStatus(id: string, status: CaseStatus): Promise<void>;
  appendAudit(entry: {
    caseId: string;
    actorId: string | null;
    actorRole: Role;
    before: { status: CaseStatus };
    after: { status: CaseStatus };
    reason: string;
  }): Promise<void>;
  hasPendingResolutionProof(caseId: string): Promise<boolean>;
  hasApprovedResolutionProof(caseId: string): Promise<boolean>;
  resolutionProofSubmittedBy(caseId: string): Promise<string | null>;
  addResolutionProof(input: { caseId: string; submittedBy: string; url: string; publicId: string; latitude: number; longitude: number; capturedAt: Date; notes: string; aiAssessment?: ResolutionComparisonAssessment | null }): Promise<void>;
  decideResolutionProof(input: { caseId: string; reviewerId: string; decision: "APPROVED" | "REJECTED"; reason: string }): Promise<void>;
  citizenOwnsCase(caseId: string, citizenId: string): Promise<boolean>;
  incrementReopenCount(caseId: string): Promise<void>;
}

export interface CaseStore {
  transaction<T>(work: (tx: CaseTransaction) => Promise<T>): Promise<T>;
}

export class CaseTransitionError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "CaseTransitionError";
  }
}

export async function transitionInTransaction(
  tx: CaseTransaction,
  input: { caseId: string; toStatus: CaseStatus; actor: CaseActor; reason: string; operation?: "draft_claim" | "citizen_report" | "case_split" | "case_merge" | "resolution_approved" | "resolution_rejected" | "citizen_reopen" },
) {
  if (!input.reason.trim()) {
    throw new CaseTransitionError(400, "REASON_REQUIRED", "A reason is required for every case transition");
  }
  const current = await tx.findCase(input.caseId);
  if (!current) {
    throw new CaseTransitionError(404, "CASE_NOT_FOUND", "Case not found");
  }

  if (!caseTransitions[current.status].includes(input.toStatus)) {
    throw new CaseTransitionError(
      409,
      "INVALID_TRANSITION",
      `A case in ${current.status} cannot move to ${input.toStatus}`,
    );
  }

  const transitionKey = `${current.status}->${input.toStatus}`;
  const allowedRoles = transitionRoles[transitionKey] ?? [];
  if (!allowedRoles.includes(input.actor.role)) {
    throw new CaseTransitionError(403, "TRANSITION_FORBIDDEN", "Your role cannot perform this transition");
  }

  if (current.status === "DRAFT" && input.toStatus === "NEW" && input.operation !== "draft_claim" && input.operation !== "citizen_report" && input.operation !== "case_split") {
    throw new CaseTransitionError(403, "DRAFT_CLAIM_REQUIRED", "A draft can become a report only through an authenticated submission flow");
  }
  if (input.operation === "case_split" && input.actor.role !== "officer" && input.actor.role !== "supervisor" && input.actor.role !== "admin") {
    throw new CaseTransitionError(403, "STAFF_REQUIRED", "Only authorized staff can split a linked report into a new case");
  }
  if (input.toStatus === "MERGED" && input.operation !== "case_merge") throw new CaseTransitionError(403, "CASE_MERGE_REQUIRED", "Cases can only be merged through the audited merge workflow");
  if (input.operation === "case_merge" && input.actor.role !== "officer" && input.actor.role !== "supervisor" && input.actor.role !== "admin") {
    throw new CaseTransitionError(403, "STAFF_REQUIRED", "Only authorized staff can merge cases");
  }

  if (input.toStatus === "RESOLVED" && (input.operation !== "resolution_approved" || !(await tx.hasApprovedResolutionProof(input.caseId)))) {
    throw new CaseTransitionError(409, "RESOLUTION_PROOF_REQUIRED", "An authorized reviewer must approve submitted resolution proof before closing this case");
  }
  if (input.toStatus === "RESOLUTION_PENDING_VERIFICATION" && !(await tx.hasPendingResolutionProof(input.caseId))) {
    throw new CaseTransitionError(409, "RESOLUTION_PROOF_REQUIRED", "Submit an after-photo before requesting completion review");
  }
  if (current.status === "RESOLUTION_PENDING_VERIFICATION" && input.toStatus === "WORK_IN_PROGRESS" && input.operation !== "resolution_rejected") {
    throw new CaseTransitionError(403, "REVIEW_REQUIRED", "Only a supervisor decision can reject resolution proof");
  }
  if (input.toStatus === "REOPENED" && input.operation !== "citizen_reopen") {
    throw new CaseTransitionError(403, "CITIZEN_REOPEN_REQUIRED", "A citizen reopen request is required");
  }

  await tx.updateCaseStatus(input.caseId, input.toStatus);
  await tx.appendAudit({
    caseId: input.caseId,
    actorId: input.actor.id,
    actorRole: input.actor.role,
    before: { status: current.status },
    after: { status: input.toStatus },
    reason: input.reason,
  });

  return { id: current.id, fromStatus: current.status, toStatus: input.toStatus };
}

export class CaseTransitionService {
  constructor(private readonly store: CaseStore) {}

  transition(input: { caseId: string; toStatus: CaseStatus; actor: CaseActor; reason: string }) {
    return this.store.transaction((tx) => transitionInTransaction(tx, input));
  }

  submitResolutionProof(input: { caseId: string; actor: CaseActor; reason: string; proof: { url: string; publicId: string; latitude: number; longitude: number; capturedAt: Date; notes: string; aiAssessment?: ResolutionComparisonAssessment | null } }) {
    return this.store.transaction(async (tx) => {
      if (input.actor.role !== "officer" && input.actor.role !== "ward_admin" && input.actor.role !== "worker" && input.actor.role !== "admin") throw new CaseTransitionError(403, "OFFICER_REQUIRED", "Only the assigned worker or responsible officer can submit resolution proof");
      const current = await tx.findCase(input.caseId);
      if (!current) throw new CaseTransitionError(404, "CASE_NOT_FOUND", "Case not found");
      if (current.status !== "WORK_IN_PROGRESS") throw new CaseTransitionError(409, "CASE_NOT_IN_PROGRESS", "Resolution proof can only be submitted for work in progress");
      await tx.addResolutionProof({ caseId: input.caseId, submittedBy: input.actor.id!, ...input.proof });
      await transitionInTransaction(tx, { caseId: input.caseId, toStatus: "RESOLUTION_PENDING_VERIFICATION", actor: input.actor, reason: input.reason });
      return { id: input.caseId, status: "RESOLUTION_PENDING_VERIFICATION" as const };
    });
  }

  decideResolution(input: { caseId: string; actor: CaseActor; decision: "approve" | "reject"; reason: string }) {
    return this.store.transaction(async (tx) => {
      if (input.actor.role !== "supervisor" && input.actor.role !== "ward_admin" && input.actor.role !== "admin") throw new CaseTransitionError(403, "SUPERVISOR_REQUIRED", "Only an authorized reviewer can review resolution proof");
      const current = await tx.findCase(input.caseId);
      if (!current) throw new CaseTransitionError(404, "CASE_NOT_FOUND", "Case not found");
      if (current.status !== "RESOLUTION_PENDING_VERIFICATION" || !(await tx.hasPendingResolutionProof(input.caseId))) throw new CaseTransitionError(409, "PROOF_NOT_PENDING", "No pending resolution proof is available for review");
      if (await tx.resolutionProofSubmittedBy(input.caseId) === input.actor.id) throw new CaseTransitionError(403, "INDEPENDENT_REVIEW_REQUIRED", "The proof submitter cannot review their own resolution evidence");
      if (input.decision === "approve") {
        await tx.decideResolutionProof({ caseId: input.caseId, reviewerId: input.actor.id!, decision: "APPROVED", reason: input.reason });
        return transitionInTransaction(tx, { caseId: input.caseId, toStatus: "RESOLVED", actor: input.actor, reason: input.reason, operation: "resolution_approved" });
      }
      await tx.decideResolutionProof({ caseId: input.caseId, reviewerId: input.actor.id!, decision: "REJECTED", reason: input.reason });
      return transitionInTransaction(tx, { caseId: input.caseId, toStatus: "WORK_IN_PROGRESS", actor: input.actor, reason: input.reason, operation: "resolution_rejected" });
    });
  }

  reopen(input: { caseId: string; actor: CaseActor; reason: string }) {
    return this.store.transaction(async (tx) => {
      if (input.actor.role !== "citizen" || !input.actor.id || !(await tx.citizenOwnsCase(input.caseId, input.actor.id))) throw new CaseTransitionError(403, "REPORTER_REQUIRED", "Only a citizen who reported this case can reopen it");
      await tx.incrementReopenCount(input.caseId);
      return transitionInTransaction(tx, { caseId: input.caseId, toStatus: "REOPENED", actor: input.actor, reason: input.reason, operation: "citizen_reopen" });
    });
  }
}
