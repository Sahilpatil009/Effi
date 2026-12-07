"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { authenticatedApi, readSession } from "../../../lib/api";

type QueueCase = {
  id: string;
  status: string;
  typeKey: string | null;
  priority: string;
  summary: string | null;
  wardId: string | null;
  assigneeId: string | null;
  slaDueAt: string | null;
  createdAt: string;
  reports: Array<{ description: string; sourceChannel: string; createdAt: string; evidence: Array<{ url: string }> }>;
};
type Queue = { items: QueueCase[]; total: number; page: number; limit: number };
const statusOptions = ["", "NEW", "NEEDS_INFO", "ASSIGNED", "UNDER_INSPECTION", "WORK_IN_PROGRESS", "RESOLUTION_PENDING_VERIFICATION", "REOPENED"];

function pretty(value: string | null) {
  return value?.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase()) ?? "Issue";
}

export default function OfficerCasesPage() {
  const router = useRouter();
  const [items, setItems] = useState<QueueCase[]>([]);
  const [status, setStatus] = useState("");
  const [myId, setMyId] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [myRole, setMyRole] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [askingId, setAskingId] = useState("");
  const [question, setQuestion] = useState("");

  const load = useCallback(async () => {
    const session = readSession();
    if (!session) { router.replace("/login"); return; }
    if (!["officer", "supervisor", "admin"].includes(session.user.role.toLowerCase())) { router.replace("/my-reports"); return; }
    setMyId(session.user.id);
    setMyRole(session.user.role.toLowerCase());
    setLoading(true);
    setError("");
    try {
      const query = status ? `?status=${encodeURIComponent(status)}` : "";
      const queue = await authenticatedApi<Queue>(`/officer/cases${query}`);
      setItems(queue.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the case queue.");
    } finally { setLoading(false); }
  }, [router, status]);

  useEffect(() => { void load(); }, [load]);

  async function takeCase(item: QueueCase) {
    setBusyId(item.id); setError(""); setNotice("");
    try {
      await authenticatedApi(`/officer/cases/${item.id}/assign`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
      setNotice("Case assigned to you.");
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not take this case."); }
    finally { setBusyId(""); }
  }

  async function advanceCase(item: QueueCase, toStatus: "UNDER_INSPECTION" | "WORK_IN_PROGRESS") {
    const reason = toStatus === "UNDER_INSPECTION" ? "Officer began on-site inspection" : "Officer began repair work";
    setBusyId(item.id); setError(""); setNotice("");
    try {
      await authenticatedApi(`/officer/cases/${item.id}/transition`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ toStatus, reason }) });
      setNotice(`Case moved to ${pretty(toStatus)}.`);
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not update this case."); }
    finally { setBusyId(""); }
  }

  async function requestInfo(item: QueueCase) {
    const reason = question.trim();
    if (reason.length < 10) { setError("Write a clear question of at least 10 characters."); return; }
    setBusyId(item.id); setError(""); setNotice("");
    try {
      await authenticatedApi(`/officer/cases/${item.id}/transition`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ toStatus: "NEEDS_INFO", reason }) });
      setNotice("Your question was sent to the citizen.");
      setAskingId(""); setQuestion("");
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not request more information."); }
    finally { setBusyId(""); }
  }

  return (
    <main className="page-shell">
      <nav className="topbar"><a className="brand" href="/">Effi<span> staff workspace</span></a><div className="nav-actions"><a className="text-link" href="/my-reports">Citizen view</a><a className="text-link" href="/">Home</a></div></nav>
      <section className="content-wrap">
        <p className="eyebrow">Officer workspace</p>
        <div className="queue-title"><div><h1>Case queue</h1><p className="muted">Review and progress cases assigned to your department.</p></div><label className="filter-label">Status<select value={status} onChange={(event) => setStatus(event.target.value)}>{statusOptions.map((option) => <option key={option} value={option}>{option ? pretty(option) : "All active cases"}</option>)}</select></label></div>
        {notice && <p className="success-message" role="status">{notice}</p>}
        {error && <div className="panel error-message" role="alert">{error} <button className="button-secondary compact" onClick={() => void load()}>Reload</button></div>}
        {loading && <p className="panel">Loading department cases…</p>}
        {!loading && !error && !items.length && <div className="panel empty-state"><h2>No cases in this queue</h2><p className="muted">New cases routed to your department will appear here.</p></div>}
        {!loading && !error && items.length > 0 && <div className="report-list">{items.map((item) => {
          const description = item.reports[0]?.description ?? item.summary ?? "No report description";
          const owned = item.assigneeId === myId;
          const overdue = item.slaDueAt ? new Date(item.slaDueAt).getTime() < Date.now() : false;
          return <article className="panel report-card" key={item.id}>
            <div className="report-heading"><div><p className="eyebrow">{pretty(item.typeKey)}{item.wardId ? ` · ${item.wardId}` : ""}</p><h2>{description}</h2></div><span className="badge">{pretty(item.status)}</span></div>
            <p className="muted">Priority: {pretty(item.priority)} · Reported {new Date(item.createdAt).toLocaleString()}</p>
            {item.slaDueAt && <p className={overdue ? "error-message" : "muted"}>{overdue ? "Past SLA deadline" : "SLA due"}: {new Date(item.slaDueAt).toLocaleString()}</p>}
            {item.reports[0]?.evidence[0] && <a className="text-link evidence-link" href={item.reports[0].evidence[0].url} target="_blank" rel="noreferrer">View submitted photo →</a>}
            <div className="case-actions">
              {myRole === "officer" && !owned && !item.assigneeId && ["NEW", "REOPENED", "ASSIGNED"].includes(item.status) && <button className="button-secondary compact" disabled={Boolean(busyId)} onClick={() => void takeCase(item)}>{busyId === item.id ? "Taking…" : "Take case"}</button>}
              {item.status === "NEW" && myRole !== "citizen" && askingId !== item.id && <button className="button-secondary compact" disabled={Boolean(busyId)} onClick={() => { setAskingId(item.id); setError(""); }}>Request information</button>}
              {owned && item.status === "ASSIGNED" && <button className="button-secondary compact" disabled={Boolean(busyId)} onClick={() => void advanceCase(item, "UNDER_INSPECTION")}>Start inspection</button>}
              {owned && item.status === "UNDER_INSPECTION" && <button className="button-secondary compact" disabled={Boolean(busyId)} onClick={() => void advanceCase(item, "WORK_IN_PROGRESS")}>Start work</button>}
              <a className="text-link" href={`/cases/${item.id}`}>Open case →</a>
            </div>
            {askingId === item.id && <div className="request-info-form"><label htmlFor={`question-${item.id}`}>What information does the citizen need to provide?</label><textarea id={`question-${item.id}`} minLength={10} maxLength={1000} rows={3} value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Ask a clear, specific question…" /><div className="case-actions"><button className="compact" disabled={Boolean(busyId)} onClick={() => void requestInfo(item)}>{busyId === item.id ? "Sending…" : "Send question"}</button><button className="button-secondary compact" onClick={() => { setAskingId(""); setQuestion(""); }}>Cancel</button></div></div>}
          </article>;
        })}</div>}
      </section>
    </main>
  );
}
