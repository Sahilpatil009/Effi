import { z } from "zod";

export const healthResponseSchema = z.object({
  status: z.literal("ok"),
  service: z.literal("effi-api"),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const caseStatuses = [
  "DRAFT",
  "NEW",
  "NEEDS_INFO",
  "ASSIGNED",
  "UNDER_INSPECTION",
  "WORK_IN_PROGRESS",
  "RESOLUTION_PENDING_VERIFICATION",
  "RESOLVED",
  "REJECTED",
  "REOPENED",
  "EXPIRED",
  "MERGED",
] as const;

export const caseStatusSchema = z.enum(caseStatuses);
export type CaseStatus = z.infer<typeof caseStatusSchema>;

export const roles = ["citizen", "officer", "supervisor", "ward_admin", "worker", "admin", "system"] as const;
export const roleSchema = z.enum(roles);
export type Role = z.infer<typeof roleSchema>;

export const caseTransitions: Readonly<Record<CaseStatus, readonly CaseStatus[]>> = {
  DRAFT: ["NEW", "EXPIRED"],
  NEW: ["ASSIGNED", "NEEDS_INFO", "REJECTED", "MERGED"],
  NEEDS_INFO: ["NEW", "REJECTED", "MERGED"],
  ASSIGNED: ["UNDER_INSPECTION", "REJECTED", "MERGED"],
  UNDER_INSPECTION: ["WORK_IN_PROGRESS", "REJECTED", "MERGED"],
  WORK_IN_PROGRESS: ["RESOLUTION_PENDING_VERIFICATION"],
  RESOLUTION_PENDING_VERIFICATION: ["RESOLVED", "WORK_IN_PROGRESS"],
  RESOLVED: ["REOPENED"],
  REJECTED: ["REOPENED"],
  REOPENED: ["ASSIGNED", "MERGED"],
  EXPIRED: [],
  MERGED: [],
};

export const transitionRoles: Readonly<Record<string, readonly Role[]>> = {
  "DRAFT->NEW": ["citizen", "officer", "supervisor", "admin"],
  "DRAFT->EXPIRED": ["system", "admin"],
  "NEW->ASSIGNED": ["officer", "supervisor", "ward_admin", "admin"],
  "NEW->NEEDS_INFO": ["officer", "supervisor", "admin"],
  "NEW->REJECTED": ["officer", "supervisor", "admin"],
  "NEEDS_INFO->NEW": ["citizen", "officer", "admin"],
  "NEEDS_INFO->REJECTED": ["officer", "supervisor", "admin"],
  "ASSIGNED->UNDER_INSPECTION": ["officer", "ward_admin", "admin"],
  "ASSIGNED->REJECTED": ["officer", "supervisor", "admin"],
  "UNDER_INSPECTION->WORK_IN_PROGRESS": ["officer", "ward_admin", "admin"],
  "UNDER_INSPECTION->REJECTED": ["officer", "supervisor", "admin"],
  "WORK_IN_PROGRESS->RESOLUTION_PENDING_VERIFICATION": ["officer", "ward_admin", "worker", "admin"],
  "RESOLUTION_PENDING_VERIFICATION->RESOLVED": ["supervisor", "ward_admin", "admin"],
  "RESOLUTION_PENDING_VERIFICATION->WORK_IN_PROGRESS": ["supervisor", "ward_admin", "admin"],
  "RESOLVED->REOPENED": ["citizen", "admin"],
  "REJECTED->REOPENED": ["citizen", "supervisor", "admin"],
  "REOPENED->ASSIGNED": ["officer", "supervisor", "ward_admin", "admin"],
  "NEW->MERGED": ["officer", "supervisor", "admin"],
  "NEEDS_INFO->MERGED": ["officer", "supervisor", "admin"],
  "ASSIGNED->MERGED": ["officer", "supervisor", "admin"],
  "UNDER_INSPECTION->MERGED": ["officer", "supervisor", "admin"],
  "REOPENED->MERGED": ["officer", "supervisor", "admin"],
};

export const createDraftSchema = z.object({
  channel: z.enum(["app", "telegram", "whatsapp"]),
  externalId: z.string().trim().min(1).max(255).optional(),
  payload: z.record(z.string(), z.unknown()).default({}),
});

export const updateDraftSchema = z.object({
  claimToken: z.string().min(20).max(200),
  payload: z.record(z.string(), z.unknown()),
});

export const transitionCaseSchema = z.object({
  toStatus: caseStatusSchema,
  reason: z.string().trim().min(1).max(1000),
});

export const resolutionProofSchema = z.object({
  url: z.url().refine((value) => new URL(value).protocol === "https:" && new URL(value).hostname === "res.cloudinary.com", "Evidence must be a secure Cloudinary URL"),
  publicId: z.string().trim().min(1).max(255),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  capturedAt: z.iso.datetime({ offset: true }),
  notes: z.string().trim().min(10).max(2000),
});

export const submitResolutionProofSchema = z.object({ ...resolutionProofSchema.shape, reason: z.string().trim().min(1).max(1000), aiComparisonConsent: z.boolean().default(false) });
export const resolutionDecisionSchema = z.object({ decision: z.enum(["approve", "reject"]), reason: z.string().trim().min(1).max(1000) });

export const reportSubmissionSchema = z.object({
  typeKey: z.string().trim().min(1).max(80),
  description: z.string().trim().min(10).max(5000),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  linkToCaseId: z.uuid().optional(),
  aiReviewToken: z.string().min(20).max(4096).optional(),
  aiReviewDeclined: z.boolean().optional(),
  evidence: z.object({
    url: z.url().refine((value) => new URL(value).protocol === "https:" && new URL(value).hostname === "res.cloudinary.com", "Evidence must be a secure Cloudinary URL"),
    publicId: z.string().trim().min(1).max(255),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    capturedAt: z.iso.datetime({ offset: true }),
  }),
});

export const departmentConfigSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(2).max(160),
});

export const priorityRulesSchema = z.object({
  keywordOverrides: z.array(z.object({
    priority: z.enum(["low", "normal", "high", "urgent"]),
    keywords: z.array(z.string().trim().min(1).max(80)).min(1).max(30),
  })).max(30).default([]),
});

export const reportTypeConfigSchema = z.object({
  key: z.string().trim().min(1).max(80).regex(/^[a-z0-9_]+$/),
  label: z.string().trim().min(2).max(160),
  evidenceRules: z.record(z.string(), z.unknown()).default({}),
  priorityRules: priorityRulesSchema.default({ keywordOverrides: [] }),
  defaultPriority: z.enum(["low", "normal", "high", "urgent"]).default("normal"),
  slaHours: z.number().int().min(1).max(8760).default(72),
  defaultDepartmentId: z.string().uuid().nullable().default(null),
});

export const serviceAreaConfigSchema = z.object({
  wardId: z.string().trim().min(1).max(80),
  departmentId: z.string().uuid(),
  boundary: z.object({
    type: z.literal("Polygon"),
    coordinates: z.array(z.array(z.array(z.number()).min(2).max(3)).min(4)).min(1),
  }),
}).superRefine((value, context) => {
  for (const ring of value.boundary.coordinates) {
    if (ring[0]?.[0] !== ring.at(-1)?.[0] || ring[0]?.[1] !== ring.at(-1)?.[1]) {
      context.addIssue({ code: "custom", path: ["boundary", "coordinates"], message: "Each polygon ring must be closed" });
    }
    for (const [longitude, latitude] of ring) {
      if (longitude < -180 || longitude > 180 || latitude < -90 || latitude > 90) {
        context.addIssue({ code: "custom", path: ["boundary", "coordinates"], message: "Polygon coordinates must be valid longitude and latitude values" });
        break;
      }
    }
  }
});

export const requestOtpSchema = z.object({ phone: z.string().trim().regex(/^\+[1-9]\d{7,14}$/, "Phone number must use E.164 format, for example +14155550123") });
export const verifyOtpSchema = z.object({ phone: z.string().trim().regex(/^\+[1-9]\d{7,14}$/), code: z.string().trim().regex(/^\d{4,10}$/) });
export const refreshSessionSchema = z.object({ refreshToken: z.string().min(32).max(256) });
export const updateProfileSchema = z.object({ name: z.string().trim().min(2).max(160).optional() }).refine((value) => Object.keys(value).length > 0, "Provide at least one profile field");

export type DepartmentConfig = z.infer<typeof departmentConfigSchema>;
export type ReportTypeConfig = z.infer<typeof reportTypeConfigSchema>;
export type ServiceAreaConfig = z.infer<typeof serviceAreaConfigSchema>;

export type CreateDraftInput = z.infer<typeof createDraftSchema>;
export type TransitionCaseInput = z.infer<typeof transitionCaseSchema>;
export type ReportSubmission = z.infer<typeof reportSubmissionSchema>;
export type ResolutionProofInput = z.infer<typeof resolutionProofSchema>;
