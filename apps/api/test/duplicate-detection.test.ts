import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../generated/prisma/client.js";
vi.mock("../src/db/prisma.js", () => ({ caseTransactionFromPrisma: vi.fn() }));
import { DraftService } from "../src/services/drafts.js";

const claimToken = "duplicate-check-test-claim-token-long-enough";
const caseId = "a66de132-04dc-477d-850b-d16ac2017959";
const draftId = "5de541a5-03a8-470a-80a2-3cc627939bd8";

const payload = {
  typeKey: "road_pothole",
  description: "Large pothole near the bus stop causing traffic damage",
  latitude: 12.9716,
  longitude: 77.5946,
  evidence: {
    url: "https://res.cloudinary.com/demo/image/upload/before.jpg",
    publicId: "before-photo",
    latitude: 12.9716,
    longitude: 77.5946,
    capturedAt: new Date().toISOString(),
  },
};

function mockClient(candidateRows: unknown[]) {
  const findMany = vi.fn(async () => candidateRows);
  const tokenHash = createHash("sha256").update(claimToken).digest("hex");
  const client = {
    draft: {
      findUnique: vi.fn(async () => ({ id: draftId, caseId, claimTokenHash: tokenHash, expiresAt: new Date(Date.now() + 60_000), status: "OPEN", payload })),
    },
    case: { findMany },
  } as unknown as PrismaClient;
  return { client, findMany };
}

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    id: "17470a1d-6a5b-4e1e-852e-135d037a7a04",
    status: "ASSIGNED",
    typeKey: "road_pothole",
    locationLat: 12.9719,
    locationLng: 77.5948,
    createdAt: new Date("2026-10-31T10:00:00Z"),
    reports: [{ description: "Pothole near the bus stop damaging vehicles" }],
    reporter: { phone: "+911234567890" },
    ...overrides,
  };
}

describe("draft duplicate suggestions", () => {
  it("ranks nearby same-category cases and returns privacy-coarsened fields", async () => {
    const { client, findMany } = mockClient([candidate()]);
    const matches = await new DraftService(client).findDuplicateCandidates({ draftId, claimToken });

    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      caseId: "17470a1d-6a5b-4e1e-852e-135d037a7a04",
      status: "ASSIGNED",
      typeKey: "road_pothole",
      approximateLocation: { latitude: 12.97, longitude: 77.59 },
    });
    expect(matches[0].matchScore).toBeGreaterThan(0.8);
    expect(matches[0].distanceMeters).toBeLessThan(100);
    expect(matches[0]).not.toHaveProperty("reporter");
    expect(matches[0]).not.toHaveProperty("description");
    expect(matches[0]).not.toHaveProperty("locationLat");
    expect(matches[0]).not.toHaveProperty("locationLng");

    const query = findMany.mock.calls[0]?.[0] as { where: { typeKey: string; status: { in: string[] }; locationLat: { gte: number; lte: number } } };
    expect(query.where.typeKey).toBe("road_pothole");
    expect(query.where.status.in).not.toContain("RESOLVED");
    expect(query.where.locationLat.lte - query.where.locationLat.gte).toBeLessThan(0.01);
  });

  it("filters out candidates outside the 500 meter radius", async () => {
    const { client } = mockClient([candidate({ locationLat: 13.01, locationLng: 77.5948 })]);
    const matches = await new DraftService(client).findDuplicateCandidates({ draftId, claimToken });
    expect(matches).toEqual([]);
  });

  it("does not disclose draft existence when the claim token is wrong", async () => {
    const { client } = mockClient([candidate()]);
    await expect(new DraftService(client).findDuplicateCandidates({ draftId, claimToken: "incorrect-token-long-enough" }))
      .rejects.toMatchObject({ statusCode: 404, code: "DRAFT_NOT_FOUND" });
  });
});
