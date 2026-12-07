"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { authenticatedApi, clearSession, readSession, signOut } from "../../lib/api";

type Report = {
  id: string;
  description: string;
  sourceChannel: string;
  createdAt: string;
  case: null | { id: string; status: string; typeKey: string; priority: string; wardId: string | null; departmentId: string | null; slaDueAt: string | null; updatedAt: string };
};
type ReportList = { items: Report[]; page: number; limit: number; total: number };

export default function MyReportsPage() {
  const router = useRouter();
  const [reports, setReports] = useState<Report[]>([]);
  const [name, setName] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!readSession()) { router.replace("/login"); return; }
    setName(readSession()?.user.name?.trim() || "there");
    try {
      const result = await authenticatedApi<ReportList>("/reports/mine");
      setReports(result.items);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load your reports.");
      if (!readSession()) router.replace("/login");
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => { void load(); }, [load]);

  async function handleSignOut() {
    await signOut();
    clearSession();
    router.replace("/login");
  }

  return (
    <main className="page-shell">
      <nav className="topbar"><a className="brand" href="/">Effi<span> civic reports</span></a><div className="nav-actions"><a className="text-link" href="/">Home</a><button className="button-secondary compact" onClick={() => void handleSignOut()}>Sign out</button></div></nav>
      <section className="content-wrap">
        <p className="eyebrow">Citizen workspace</p>
        <h1>Your reports, {name}</h1>
        <p className="muted">Follow the status and latest update for each issue you have reported.</p>
        {loading && <p className="panel">Loading your reports…</p>}
        {!loading && error && <div className="panel error-message" role="alert">{error} <button className="button-secondary compact" onClick={() => { setLoading(true); void load(); }}>Try again</button></div>}
        {!loading && !error && reports.length === 0 && <div className="panel empty-state"><h2>No reports yet</h2><p className="muted">Once you submit an issue, you can track it here.</p></div>}
        {!loading && !error && reports.length > 0 && <div className="report-list">{reports.map((report) => (
          <article className="panel report-card" key={report.id}>
            <div className="report-heading"><div><p className="eyebrow">{report.case?.typeKey?.replaceAll("_", " ") ?? "Report"}</p><h2>{report.description}</h2></div><span className="badge">{report.case?.status?.replaceAll("_", " ") ?? "Draft"}</span></div>
            <p className="muted">Submitted {new Date(report.createdAt).toLocaleString()} · via {report.sourceChannel.toLowerCase()}</p>
            {report.case && <a className="text-link" href={`/cases/${report.case.id}`}>View case updates →</a>}
          </article>
        ))}</div>}
      </section>
    </main>
  );
}
