import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReportSubmission } from "@effi/shared";
import { AiService, type ReportAiAssessment } from "../src/services/ai.js";

const report: ReportSubmission = {
  typeKey: "roads",
  description: "A deep pothole is blocking half of the road near the bus stop.",
  latitude: 12.9716,
  longitude: 77.5946,
  evidence: { url: "https://res.cloudinary.com/demo/image/upload/sample.jpg", publicId: "effi/app/sample", latitude: 12.9716, longitude: 77.5946, capturedAt: "2026-12-01T10:00:00.000Z" },
};

const assessment: ReportAiAssessment = {
  summary: "A pothole near a bus stop is obstructing part of the road.", categoryFit: "fits", recommendedPriority: "high",
  priorityReason: "The report says the pothole blocks part of the road.", evidenceRelevance: "relevant", evidenceQuality: "usable",
  evidenceNotes: "The photo appears to show road surface damage.", followUpQuestion: "Can you share which direction of travel is affected?", needsMoreInfo: false,
};

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.GROQ_API_KEY;
  delete process.env.GROQ_MODEL;
  delete process.env.JWT_ACCESS_SECRET;
});

describe("AI report interpretation", () => {
  it("uses a structured tool result and vision input without sending location coordinates", async () => {
    process.env.GROQ_API_KEY = "test-key";
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { tool_calls: [{ function: { name: "record_report_interpretation", arguments: JSON.stringify(assessment) } }] } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(new AiService().interpretReport({ report })).resolves.toEqual(assessment);
    const [, options] = fetchMock.mock.calls[0] as [string, RequestInit];
    const serialized = JSON.stringify(JSON.parse(String(options.body)));
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(serialized).toContain("record_report_interpretation");
    expect(serialized).toContain("https://res.cloudinary.com/demo/image/upload/sample.jpg");
    expect(serialized).not.toContain("12.9716");
    expect(serialized).toContain("untrusted data");
  });

  it("returns no analysis when the provider is not configured", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(new AiService().interpretReport({ report })).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("binds confirmation to a citizen and the exact report content", () => {
    process.env.JWT_ACCESS_SECRET = "test-signing-secret-that-is-at-least-32-characters";
    const service = new AiService();
    const token = service.createReviewToken("citizen-1", report, assessment);
    expect(service.verifyReviewToken(token, "citizen-1", report)).toEqual(assessment);
    expect(service.verifyReviewToken(token, "citizen-2", report)).toBeNull();
    expect(service.verifyReviewToken(token, "citizen-1", { ...report, description: "A different issue description that has changed." })).toBeNull();
  });
});
