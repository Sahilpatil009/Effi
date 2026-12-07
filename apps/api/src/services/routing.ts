import type { Prisma } from "../../generated/prisma/client.js";
import type { PrismaClient } from "../../generated/prisma/client.js";
import type { DepartmentConfig, ReportTypeConfig, ServiceAreaConfig } from "@effi/shared";
import { priorityRulesSchema } from "@effi/shared";
import { CaseTransitionError } from "./case-transition.js";

export class RoutingService {
  constructor(private readonly client: PrismaClient) {}

  async configureDepartment(input: DepartmentConfig) {
    if (input.id) {
      return this.client.department.upsert({ where: { id: input.id }, create: { id: input.id, name: input.name }, update: { name: input.name } });
    }
    return this.client.department.upsert({ where: { name: input.name }, create: { name: input.name }, update: {} });
  }

  configureReportType(input: ReportTypeConfig) {
    const { evidenceRules, priorityRules, ...fields } = input;
    return this.client.reportType.upsert({
      where: { key: input.key },
      create: { ...fields, evidenceRules: evidenceRules as Prisma.InputJsonValue, priorityRules: priorityRules as Prisma.InputJsonValue },
      update: { ...fields, evidenceRules: evidenceRules as Prisma.InputJsonValue, priorityRules: priorityRules as Prisma.InputJsonValue },
    });
  }

  configureServiceArea(input: ServiceAreaConfig) {
    return this.client.serviceArea.upsert({
      where: { wardId: input.wardId },
      create: { wardId: input.wardId, departmentId: input.departmentId, boundary: input.boundary as Prisma.InputJsonValue },
      update: { departmentId: input.departmentId, boundary: input.boundary as Prisma.InputJsonValue },
    });
  }

  async getConfiguration() {
    const [departments, reportTypes, serviceAreas] = await Promise.all([
      this.client.department.findMany({ orderBy: { name: "asc" } }),
      this.client.reportType.findMany({ orderBy: { key: "asc" } }),
      this.client.serviceArea.findMany({ select: { id: true, wardId: true, departmentId: true }, orderBy: { wardId: "asc" } }),
    ]);
    return { departments, reportTypes, serviceAreas };
  }

  async resolve(input: { typeKey: string; description: string; latitude: number; longitude: number }, db: PrismaClient | Prisma.TransactionClient = this.client) {
    const type = await db.reportType.findUnique({ where: { key: input.typeKey } });
    if (!type) throw new CaseTransitionError(422, "REPORT_TYPE_NOT_CONFIGURED", "This issue category is not configured for the service area");

    const areaCount = await db.serviceArea.count();
    if (!areaCount) throw new CaseTransitionError(503, "SERVICE_AREA_NOT_CONFIGURED", "The service jurisdiction has not been configured yet");
    const areas = await db.$queryRaw<Array<{ ward_id: string; department_id: string }>>`
      SELECT ward_id, department_id
      FROM service_areas
      WHERE ST_Covers(
        ST_SetSRID(ST_GeomFromGeoJSON(boundary::text), 4326),
        ST_SetSRID(ST_MakePoint(${input.longitude}, ${input.latitude}), 4326)
      )
      ORDER BY ward_id
      LIMIT 1
    `;
    const area = areas[0];
    if (!area) throw new CaseTransitionError(422, "OUT_OF_JURISDICTION", "The report location is outside the configured service area");
    const priorityRules = priorityRulesSchema.safeParse(type.priorityRules);
    const normalizedDescription = input.description.toLowerCase();
    const priority = priorityRules.success
      ? priorityRules.data.keywordOverrides.find((rule) => rule.keywords.some((keyword) => normalizedDescription.includes(keyword.toLowerCase())))?.priority ?? type.defaultPriority
      : type.defaultPriority;
    return {
      typeKey: type.key,
      priority,
      departmentId: type.defaultDepartmentId ?? area.department_id,
      wardId: area.ward_id,
      slaDueAt: new Date(Date.now() + type.slaHours * 60 * 60 * 1000),
    };
  }
}

export type { DepartmentConfig, ReportTypeConfig, ServiceAreaConfig };
