"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { authenticatedApi, readSession } from "../../lib/api";

type WorkerTask = { id: string; wardId: string | null; typeKey: string | null; status: string; priority: string; summary: string | null; slaDueAt: string | null; createdAt: string };
type WorkerDashboard = { worker: { id: string; name: string | null }; total: number; items: WorkerTask[] };

function pretty(value: string | null) { return (value ?? "Civic issue").replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase()); }

export default function WorkerDashboardPage() {
  const router = useRouter();
  const [dashboard, setDashboard] = useState<WorkerDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const session = readSession();
    if (!session) { router.replace("/login"); return; }
    if (session.user.role.toLowerCase() !== "worker") { router.replace("/"); return; }
    try { setDashboard(await authenticatedApi<WorkerDashboard>("/worker/dashboard")); setError(""); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not load your assigned work."); }
    finally { setLoading(false); }
  }, [router]);

  useEffect(() => { void load(); }, [load]);

  return <main className="page-shell">
    <nav className="topbar"><a className="brand" href="/">Effi<span> worker workspace</span></a><a className="text-link" href="/">Home</a></nav>
    <section className="content-wrap ward-dashboard">
      <p className="eyebrow">Field worker</p><h1>My assigned work</h1>
      <p className="muted">Open a task to see its location and report details. When work is ready, submit a fresh after-photo with location access enabled. Your ward officer will review it.</p>
      {loading && <p className="panel">Loading your tasks…</p>}
      {error && <div className="panel error-message" role="alert">{error} <button className="button-secondary compact" onClick={() => void load()}>Try again</button></div>}
      {dashboard && <>
        <p className="ward-scope">Worker: <strong>{dashboard.worker.name || "Field worker"}</strong> · {dashboard.total} active task{dashboard.total === 1 ? "" : "s"}</p>
        {!dashboard.items.length ? <div className="panel empty-state"><h2>No active tasks</h2><p className="muted">Tasks assigned to your phone will appear here.</p></div> : <div className="ward-case-list">{dashboard.items.map((task) => <article className="panel ward-case-card" key={task.id}>
          <div className="report-heading"><div><p className="eyebrow">{pretty(task.typeKey)}{task.wardId ? ` · ${task.wardId}` : ""}</p><h2>{task.summary || "Civic issue"}</h2></div><span className="badge">{pretty(task.status)}</span></div>
          <div className="ward-case-facts"><p><strong>Priority</strong><span>{pretty(task.priority)}</span></p><p><strong>Target date</strong><span>{task.slaDueAt ? new Date(task.slaDueAt).toLocaleString() : "Not set"}</span></p><p><strong>Assigned</strong><span>{new Date(task.createdAt).toLocaleDateString()}</span></p></div>
          <div className="case-actions"><a className="button-link compact" href={`/cases/${task.id}`}>{task.status === "WORK_IN_PROGRESS" ? "Open task and submit after-photo →" : "Open task details →"}</a></div>
        </article>)}</div>}
      </>}
    </section>
  </main>;
}
