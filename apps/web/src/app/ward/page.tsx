"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { authenticatedApi, readSession, roleHomePath } from "../../lib/api";

type WardCase = {
  id: string; wardId: string | null; typeKey: string | null; status: string; priority: string; summary: string | null;
  slaDueAt: string | null; createdAt: string; updatedAt: string; elapsedDays: number; daysOverdue: number;
  assigneeId: string | null; assignedWorkerName: string | null; assignedWorkerPhone: string | null; assignedWorkerAt: string | null;
  responsibleOfficer: { name: string; isYou: boolean } | null;
};
type Dashboard = { wardIds: string[]; total: number; open: number; overdue: number; byStatus: Array<{ status: string; count: number }>; items: WardCase[] };

function pretty(value: string | null) { return (value ?? "Civic issue").replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase()); }
function dateLabel(value: string | null) { return value ? new Date(value).toLocaleDateString() : "No SLA set"; }

export default function WardDashboardPage() {
  const router = useRouter();
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [assignmentCaseId, setAssignmentCaseId] = useState("");
  const [workerName, setWorkerName] = useState("");
  const [workerPhone, setWorkerPhone] = useState("");
  const [busyId, setBusyId] = useState("");

  const load = useCallback(async () => {
    const session = readSession();
    if (!session) { router.replace("/login"); return; }
    if (session.user.role.toLowerCase() !== "ward_admin") { router.replace(roleHomePath(session.user.role)); return; }
    try { setDashboard(await authenticatedApi<Dashboard>("/ward/dashboard")); setError(""); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not load your ward dashboard."); }
    finally { setLoading(false); }
  }, [router]);
  useEffect(() => { void load(); }, [load]);

  async function assignWork(event: FormEvent) {
    event.preventDefault();
    if (!assignmentCaseId) return;
    setBusyId(assignmentCaseId); setError(""); setNotice("");
    try {
      await authenticatedApi(`/ward/cases/${encodeURIComponent(assignmentCaseId)}/assign-work`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ workerName: workerName.trim(), workerPhone: workerPhone.trim() }) });
      setNotice(`Work assigned to ${workerName.trim()}. You are responsible for submitting the after-photo.`);
      setAssignmentCaseId(""); setWorkerName(""); setWorkerPhone("");
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not assign this work."); }
    finally { setBusyId(""); }
  }

  async function moveCase(item: WardCase, toStatus: "UNDER_INSPECTION" | "WORK_IN_PROGRESS") {
    setBusyId(item.id); setError(""); setNotice("");
    try {
      await authenticatedApi(`/cases/${encodeURIComponent(item.id)}/transition`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ toStatus, reason: toStatus === "UNDER_INSPECTION" ? "Ward officer started the inspection" : "Ward officer confirmed work has started" }) });
      setNotice(`Case moved to ${pretty(toStatus)}.`); await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not update this case."); }
    finally { setBusyId(""); }
  }

  return <main className="page-shell">
    <nav className="topbar"><a className="brand" href="/">Effi<span> ward workspace</span></a><a className="text-link" href="/">Home</a></nav>
    <section className="content-wrap ward-dashboard">
      <p className="eyebrow">Ward operations</p><h1>Ward progress</h1>
      <p className="muted">Assign workers, track progress in your wards, and review after-photos before marking work resolved.</p>
      {notice && <p className="success-message" role="status">{notice}</p>}
      {loading && <p className="panel">Loading ward cases…</p>}
      {error && <div className="panel error-message" role="alert">{error} <button className="button-secondary compact" onClick={() => void load()}>Try again</button></div>}
      {dashboard && <>
        <p className="ward-scope">Your wards: <strong>{dashboard.wardIds.join(", ")}</strong></p>
        <div className="admin-stat-grid">
          <article className="panel admin-stat"><span>All cases</span><strong>{dashboard.total}</strong></article>
          <article className="panel admin-stat"><span>Open cases</span><strong>{dashboard.open}</strong></article>
          <article className="panel admin-stat"><span>Past SLA</span><strong>{dashboard.overdue}</strong></article>
        </div>
        <section className="panel ward-status-panel"><h2>Cases by status</h2><div className="ward-status-list">{dashboard.byStatus.map((row) => <span className="badge" key={row.status}>{pretty(row.status)} · {row.count}</span>)}</div></section>
        <div className="queue-title ward-case-heading"><h2>Case progress</h2><span className="muted">Showing up to 200 cases, oldest SLA first</span></div>
        {!dashboard.items.length ? <div className="panel empty-state"><h2>No cases in your wards yet</h2><p className="muted">New reports routed to your wards will appear here.</p></div> : <div className="ward-case-list">{dashboard.items.map((item) => <article className="panel ward-case-card" key={item.id}>
          <div className="report-heading"><div><p className="eyebrow">{pretty(item.typeKey)}{item.wardId ? ` · ${item.wardId}` : ""}</p><h2>{item.summary || "Issue report"}</h2></div><span className="badge">{pretty(item.status)}</span></div>
          <div className="ward-case-facts"><p><strong>Assigned worker</strong><span>{item.assignedWorkerName || "Not assigned"}</span></p><p><strong>Worker phone</strong><span>{item.assignedWorkerPhone || "—"}</span></p><p><strong>Ward officer</strong><span>{item.responsibleOfficer?.name || "Not assigned"}</span></p><p><strong>Open for</strong><span>{item.elapsedDays} days</span></p><p><strong>SLA target</strong><span>{dateLabel(item.slaDueAt)}</span></p><p><strong>Priority</strong><span>{pretty(item.priority)}</span></p></div>
          {item.daysOverdue > 0 && <p className="ward-overdue">Overdue by {item.daysOverdue} day{item.daysOverdue === 1 ? "" : "s"}</p>}
          <div className="case-actions">
            {(!item.responsibleOfficer || item.responsibleOfficer.isYou) && ["NEW", "REOPENED", "ASSIGNED", "UNDER_INSPECTION", "WORK_IN_PROGRESS"].includes(item.status) && <button className="button-secondary compact" disabled={Boolean(busyId)} onClick={() => { setAssignmentCaseId(assignmentCaseId === item.id ? "" : item.id); setWorkerName(item.assignedWorkerName ?? ""); setWorkerPhone(item.assignedWorkerPhone ?? ""); setError(""); }}>{assignmentCaseId === item.id ? "Close assignment" : item.assignedWorkerName ? "Assign or reassign worker" : "Assign work"}</button>}
            {item.responsibleOfficer?.isYou && item.status === "ASSIGNED" && <button className="button-secondary compact" disabled={Boolean(busyId)} onClick={() => void moveCase(item, "UNDER_INSPECTION")}>Start inspection</button>}
            {item.responsibleOfficer?.isYou && item.status === "UNDER_INSPECTION" && <button className="button-secondary compact" disabled={Boolean(busyId)} onClick={() => void moveCase(item, "WORK_IN_PROGRESS")}>Start work</button>}
            {item.responsibleOfficer?.isYou && <a className="text-link" href={`/cases/${item.id}`}>{item.status === "RESOLUTION_PENDING_VERIFICATION" ? "Review worker photo →" : item.status === "WORK_IN_PROGRESS" ? "View work →" : "Open case →"}</a>}
          </div>
          {assignmentCaseId === item.id && <form className="worker-assignment-form" onSubmit={(event) => void assignWork(event)}><h3>Assign worker</h3><p className="muted">Enter the field worker’s name and phone. This creates their Effi worker account. They sign in at the usual login page with this phone and OTP, then upload the after-photo from their assigned task. You review the photo and decide whether to mark the case resolved.</p><div className="admin-fields"><div><label htmlFor={`worker-name-${item.id}`}>Worker name</label><input id={`worker-name-${item.id}`} value={workerName} onChange={(event) => setWorkerName(event.target.value)} minLength={2} maxLength={160} required /></div><div><label htmlFor={`worker-phone-${item.id}`}>Worker phone</label><input id={`worker-phone-${item.id}`} type="tel" inputMode="tel" value={workerPhone} onChange={(event) => setWorkerPhone(event.target.value)} pattern="\+[1-9][0-9]{7,14}" placeholder="+91…" required /></div></div><button disabled={busyId === item.id}>{busyId === item.id ? "Assigning…" : "Confirm assignment"}</button></form>}
        </article>)}</div>}
      </>}
    </section>
  </main>;
}
