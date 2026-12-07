import type { Channel, CaseStatus, PrismaClient } from "../../generated/prisma/client.js";

type MessageSender = {
  sendText(recipient: string, text: string): Promise<void>;
};

const statusLabel: Record<CaseStatus, string> = {
  DRAFT: "Draft",
  NEW: "Registered and awaiting review",
  NEEDS_INFO: "The officer needs more information",
  ASSIGNED: "Assigned to the responsible team",
  UNDER_INSPECTION: "Under inspection",
  WORK_IN_PROGRESS: "Work is in progress",
  RESOLUTION_PENDING_VERIFICATION: "Repair submitted for supervisor verification",
  RESOLVED: "Marked resolved after verification",
  REJECTED: "Rejected",
  REOPENED: "Reopened for further work",
  EXPIRED: "Draft expired before submission",
  MERGED: "Merged into another case",
};

export class NotificationService {
  constructor(
    private readonly client: PrismaClient,
    private readonly telegram?: MessageSender,
    private readonly whatsapp?: MessageSender,
  ) {}

  async caseStatusChanged(caseId: string, status: CaseStatus, detail?: string) {
    const record = await this.client.case.findUnique({
      where: { id: caseId },
      select: { id: true, typeKey: true, reports: { select: { reporterId: true } } },
    });
    if (!record) return;
    const reporterIds = [...new Set(record.reports.map((report) => report.reporterId))];
    if (!reporterIds.length) return;
    const links = await this.client.channelLink.findMany({
      where: { userId: { in: reporterIds } },
      select: { userId: true, channel: true, externalId: true },
    });

    for (const link of links) {
      const template = `CASE_STATUS_${status}`;
      const notification = await this.client.notification.create({
        data: { userId: link.userId, caseId, channel: link.channel, template, status: "PENDING" },
        select: { id: true },
      });
      const sender = this.senderFor(link.channel);
      if (!sender) {
        await this.client.notification.update({ where: { id: notification.id }, data: { status: "FAILED" } });
        continue;
      }
      const category = record.typeKey ? ` (${record.typeKey.replaceAll("_", " ")})` : "";
      const detailLine = detail ? `\n${status === "NEEDS_INFO" ? "Officer question" : "Update"}: ${detail}` : "";
      const message = `Effi update${category}\nCase: ${record.id}\nStatus: ${statusLabel[status]}${detailLine}\nReply “status ${record.id}” to check again.`;
      try {
        await sender.sendText(link.externalId, message);
        await this.client.notification.update({ where: { id: notification.id }, data: { status: "SENT", sentAt: new Date() } });
      } catch (error) {
        await this.client.notification.update({ where: { id: notification.id }, data: { status: "FAILED" } });
        console.error("Effi status notification delivery failed", { notificationId: notification.id, channel: link.channel, error });
      }
    }
  }

  async reportLinked(caseId: string) {
    const record = await this.client.case.findUnique({ where: { id: caseId }, select: { id: true, typeKey: true, reports: { select: { reporterId: true } } } });
    if (!record) return;
    const reporterIds = [...new Set(record.reports.map((report) => report.reporterId))];
    const links = await this.client.channelLink.findMany({ where: { userId: { in: reporterIds } }, select: { userId: true, channel: true, externalId: true } });
    for (const link of links) {
      const notification = await this.client.notification.create({ data: { userId: link.userId, caseId, channel: link.channel, template: "REPORT_LINKED", status: "PENDING" }, select: { id: true } });
      const sender = this.senderFor(link.channel);
      if (!sender) {
        await this.client.notification.update({ where: { id: notification.id }, data: { status: "FAILED" } });
        continue;
      }
      const category = record.typeKey ? ` (${record.typeKey.replaceAll("_", " ")})` : "";
      try {
        await sender.sendText(link.externalId, `Effi update${category}\nA citizen added a related report to case ${record.id}.\nReply “status ${record.id}” to check the case.`);
        await this.client.notification.update({ where: { id: notification.id }, data: { status: "SENT", sentAt: new Date() } });
      } catch (error) {
        await this.client.notification.update({ where: { id: notification.id }, data: { status: "FAILED" } });
        console.error("Effi linked report notification delivery failed", { notificationId: notification.id, error });
      }
    }
  }

  private senderFor(channel: Channel) {
    return channel === "TELEGRAM" ? this.telegram : channel === "WHATSAPP" ? this.whatsapp : undefined;
  }
}
