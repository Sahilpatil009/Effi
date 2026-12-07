import { createHmac, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createApiApp } from "../src/app.js";
import { caseTransitions, transitionRoles, type CaseStatus } from "@effi/shared";
import {
  CaseTransitionService,
  type CaseActor,
  type CaseSnapshot,
  type CaseStore,
  type CaseTransaction,
} from "../src/services/case-transition.js";
import type { DraftService } from "../src/services/drafts.js";
import type { OfficerCaseService } from "../src/services/officer-cases.js";

const secret = "phase-one-test-secret-that-is-at-least-32-bytes-long";
const caseId = "42c7a2b0-61de-47f3-9850-0113302672a2";
const citizenId = "f00efbe8-09d7-4976-b5aa-53b999955a12";

function jwt(actorId: string, role: CaseActor["role"], exp = Math.floor(Date.now() / 1000) + 300) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ sub: actorId, role, exp })).toString("base64url");
  const content = `${header}.${payload}`;
  const signature = createHmac("sha256", secret).update(content).digest("base64url");
  return `${content}.${signature}`;
}

class MemoryCaseStore implements CaseStore {
  status: CaseSnapshot["status"];
  audits: Array<{ before: { status: CaseSnapshot["status"] }; after: { status: CaseSnapshot["status"] } }> = [];
  failAudit = false;
  pendingProof = false;
  approvedProof = false;
  proofSubmitter: string | null = null;

  constructor(initialStatus: CaseStatus = "NEW") {
    this.status = initialStatus;
  }

  async transaction<T>(work: (tx: CaseTransaction) => Promise<T>): Promise<T> {
    let nextStatus = this.status;
    const nextAudits = [...this.audits];
    const tx: CaseTransaction = {
      findCase: async (id) => id === caseId ? { id, status: nextStatus } : null,
      updateCaseStatus: async (_id, status) => { nextStatus = status; },
      appendAudit: async (entry) => {
        if (this.failAudit) throw new Error("audit unavailable");
        nextAudits.push({ before: entry.before, after: entry.after });
      },
      hasPendingResolutionProof: async () => this.pendingProof,
      hasApprovedResolutionProof: async () => this.approvedProof,
      resolutionProofSubmittedBy: async () => this.proofSubmitter,
      addResolutionProof: async ({ submittedBy }) => { this.pendingProof = true; this.proofSubmitter = submittedBy; },
      decideResolutionProof: async ({ decision }) => { this.pendingProof = false; this.approvedProof = decision === "APPROVED"; },
      citizenOwnsCase: async (_caseId, id) => id === citizenId,
      incrementReopenCount: async () => {},
    };
    const result = await work(tx);
    this.status = nextStatus;
    this.audits = nextAudits;
    return result;
  }
}

function setup() {
  process.env.JWT_ACCESS_SECRET = secret;
  const store = new MemoryCaseStore();
  const caseService = new CaseTransitionService(store);
  const app = createApiApp({
    caseService,
    draftService: {} as DraftService,
    officerCaseService: {
      transitionInDepartment: (id, actor, toStatus, reason) => caseService.transition({ caseId: id, actor, toStatus, reason }),
    } as unknown as OfficerCaseService,
  });
  return { app, store };
}

afterEach(() => {
  delete process.env.JWT_ACCESS_SECRET;
});

describe("Phase 1 case transition API", () => {
  it("reports health", async () => {
    const { app } = setup();
    const response = await request(app).get("/api/v1/health");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ok", service: "effi-api" });
  });

  it("requires a valid signed access token", async () => {
    const { app } = setup();
    const response = await request(app).post(`/api/v1/cases/${caseId}/transition`).send({
      toStatus: "ASSIGNED",
      reason: "Reviewed",
    });
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHENTICATED");
  });

  it("applies an allowed transition and writes its audit record", async () => {
    const { app, store } = setup();
    const response = await request(app)
      .post(`/api/v1/cases/${caseId}/transition`)
      .set("Authorization", `Bearer ${jwt(randomUUID(), "officer")}`)
      .send({ toStatus: "ASSIGNED", reason: "Assigned to the road team" });

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({ id: caseId, fromStatus: "NEW", toStatus: "ASSIGNED" });
    expect(store.status).toBe("ASSIGNED");
    expect(store.audits).toEqual([{ before: { status: "NEW" }, after: { status: "ASSIGNED" } }]);
  });

  it("rejects transitions outside the state map without changing the case", async () => {
    const { app, store } = setup();
    const response = await request(app)
      .post(`/api/v1/cases/${caseId}/transition`)
      .set("Authorization", `Bearer ${jwt(randomUUID(), "officer")}`)
      .send({ toStatus: "RESOLVED", reason: "Trying to skip the workflow" });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("INVALID_TRANSITION");
    expect(store.status).toBe("NEW");
    expect(store.audits).toHaveLength(0);
  });

  it("accepts mapped transitions while keeping proof and reopen gates enforced", async () => {
    let checked = 0;
    for (const [from, destinations] of Object.entries(caseTransitions) as [CaseStatus, readonly CaseStatus[]][]) {
      for (const toStatus of destinations) {
        const store = new MemoryCaseStore(from);
        const roles = transitionRoles[`${from}->${toStatus}`];
        expect(roles?.length).toBeGreaterThan(0);
        const actor = { id: randomUUID(), role: roles![0] };
        if (from === "DRAFT" && toStatus === "NEW") {
          await expect(new CaseTransitionService(store).transition({ caseId, toStatus, actor, reason: "Test" }))
            .rejects.toMatchObject({ code: "DRAFT_CLAIM_REQUIRED" });
          checked += 1;
          continue;
        }
        if (toStatus === "REOPENED") {
          await expect(new CaseTransitionService(store).transition({ caseId, toStatus, actor, reason: "Test" }))
            .rejects.toMatchObject({ code: "CITIZEN_REOPEN_REQUIRED" });
          checked += 1;
          continue;
        }
        if (toStatus === "MERGED") {
          await expect(new CaseTransitionService(store).transition({ caseId, toStatus, actor, reason: "Test merge gate" }))
            .rejects.toMatchObject({ code: "CASE_MERGE_REQUIRED" });
          checked += 1;
          continue;
        }
        if (toStatus === "RESOLVED") {
          await expect(new CaseTransitionService(store).transition({ caseId, toStatus, actor, reason: "Test" }))
            .rejects.toMatchObject({ code: "RESOLUTION_PROOF_REQUIRED" });
        } else if (toStatus === "RESOLUTION_PENDING_VERIFICATION") {
          await expect(new CaseTransitionService(store).transition({ caseId, toStatus, actor, reason: "Test" }))
            .rejects.toMatchObject({ code: "RESOLUTION_PROOF_REQUIRED" });
        } else if (from === "RESOLUTION_PENDING_VERIFICATION" && toStatus === "WORK_IN_PROGRESS") {
          await expect(new CaseTransitionService(store).transition({ caseId, toStatus, actor, reason: "Test" }))
            .rejects.toMatchObject({ code: "REVIEW_REQUIRED" });
        } else {
          const result = await new CaseTransitionService(store).transition({ caseId, toStatus, actor, reason: "Test" });
          expect(result).toMatchObject({ fromStatus: from, toStatus });
          expect(store.audits).toHaveLength(1);
        }
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(10);
  });

  it("requires supervisor approval before a case can be resolved", async () => {
    const store = new MemoryCaseStore("WORK_IN_PROGRESS");
    const service = new CaseTransitionService(store);
    await service.submitResolutionProof({ caseId, actor: { id: randomUUID(), role: "officer" }, reason: "Repair is complete", proof: { url: "https://res.cloudinary.com/demo/image/upload/after.jpg", publicId: "after", latitude: 12, longitude: 77, capturedAt: new Date(), notes: "Road surface has been repaired" } });
    expect(store.status).toBe("RESOLUTION_PENDING_VERIFICATION");
    const result = await service.decideResolution({ caseId, actor: { id: randomUUID(), role: "supervisor" }, decision: "approve", reason: "Independently inspected and verified" });
    expect(result.toStatus).toBe("RESOLVED");
    expect(store.status).toBe("RESOLVED");
  });

  it("returns rejected proof to work in progress and permits only the reporter to reopen", async () => {
    const store = new MemoryCaseStore("WORK_IN_PROGRESS");
    const service = new CaseTransitionService(store);
    await service.submitResolutionProof({ caseId, actor: { id: randomUUID(), role: "officer" }, reason: "Ready for review", proof: { url: "https://res.cloudinary.com/demo/image/upload/after.jpg", publicId: "after", latitude: 12, longitude: 77, capturedAt: new Date(), notes: "Repair evidence for inspection" } });
    await service.decideResolution({ caseId, actor: { id: randomUUID(), role: "supervisor" }, decision: "reject", reason: "Repair is incomplete" });
    expect(store.status).toBe("WORK_IN_PROGRESS");
    store.status = "RESOLVED";
    await expect(service.reopen({ caseId, actor: { id: randomUUID(), role: "citizen" }, reason: "Problem returned" })).rejects.toMatchObject({ code: "REPORTER_REQUIRED" });
    const reopened = await service.reopen({ caseId, actor: { id: citizenId, role: "citizen" }, reason: "Problem returned after repair" });
    expect(reopened.toStatus).toBe("REOPENED");
  });

  it("prevents direct transition of an unclaimed draft into an officer-visible report", async () => {
    const { app, store } = setup();
    store.status = "DRAFT";
    const response = await request(app)
      .post(`/api/v1/cases/${caseId}/transition`)
      .set("Authorization", `Bearer ${jwt(citizenId, "citizen")}`)
      .send({ toStatus: "NEW", reason: "Attempt to bypass report claim" });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("DRAFT_CLAIM_REQUIRED");
    expect(store.status).toBe("DRAFT");
    expect(store.audits).toHaveLength(0);
  });

  it("rejects role violations", async () => {
    const { app, store } = setup();
    const response = await request(app)
      .post(`/api/v1/cases/${caseId}/transition`)
      .set("Authorization", `Bearer ${jwt(citizenId, "citizen")}`)
      .send({ toStatus: "ASSIGNED", reason: "Citizen cannot assign" });

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("TRANSITION_FORBIDDEN");
    expect(store.status).toBe("NEW");
    expect(store.audits).toHaveLength(0);
  });

  it("blocks resolution until a supervisor approves proof", async () => {
    const { app, store } = setup();
    store.status = "RESOLUTION_PENDING_VERIFICATION";
    const response = await request(app)
      .post(`/api/v1/cases/${caseId}/transition`)
      .set("Authorization", `Bearer ${jwt(randomUUID(), "supervisor")}`)
      .send({ toStatus: "RESOLVED", reason: "Approval attempted before evidence gate" });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("RESOLUTION_PROOF_REQUIRED");
    expect(store.status).toBe("RESOLUTION_PENDING_VERIFICATION");
    expect(store.audits).toHaveLength(0);
  });

  it("rolls back a status update when audit persistence fails", async () => {
    const { app, store } = setup();
    store.failAudit = true;
    const response = await request(app)
      .post(`/api/v1/cases/${caseId}/transition`)
      .set("Authorization", `Bearer ${jwt(randomUUID(), "officer")}`)
      .send({ toStatus: "ASSIGNED", reason: "Audit atomicity check" });

    expect(response.status).toBe(500);
    expect(store.status).toBe("NEW");
    expect(store.audits).toHaveLength(0);
  });
});
