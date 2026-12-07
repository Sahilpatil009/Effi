"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { authenticatedApi, readSession, roleHomePath } from "../../lib/api";

type AdminConfig = { departments: Array<{ id: string; name: string }>; reportTypes: Array<{ key: string; label: string }>; serviceAreas: Array<{ wardId: string }> };
type WardAdmin = { id: string; name: string | null; phone: string; wardIds: string[] };
type SlaAlert = { id: string; wardId: string | null; status: string; typeKey: string | null; priority: string; summary: string | null; assignedWorkerName: string | null; slaLevel: number; escalatedAt: string | null; slaDueAt: string | null; createdAt: string };

export default function AdminDashboardPage() {
  const router = useRouter();
  const [config, setConfig] = useState<AdminConfig | null>(null);
  const [wardAdmins, setWardAdmins] = useState<WardAdmin[]>([]);
  const [slaAlerts, setSlaAlerts] = useState<SlaAlert[]>([]);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [wardIds, setWardIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    const session = readSession();
    if (!session) { router.replace("/login"); return; }
    if (session.user.role.toLowerCase() !== "admin") { router.replace(roleHomePath(session.user.role)); return; }
    try {
      const [nextConfig, nextWardAdmins, nextAlerts] = await Promise.all([
        authenticatedApi<AdminConfig>("/admin/routing/config"),
        authenticatedApi<WardAdmin[]>("/admin/ward-admins"),
        authenticatedApi<SlaAlert[]>("/admin/alerts/overdue"),
      ]);
      setConfig(nextConfig);
      setWardAdmins(nextWardAdmins);
      setSlaAlerts(nextAlerts);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the admin workspace.");
    } finally { setLoading(false); }
  }, [router]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void authenticatedApi<SlaAlert[]>("/admin/alerts/overdue").then(setSlaAlerts).catch(() => undefined);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  async function saveWardAdmin(event: FormEvent) {
    event.preventDefault();
    setSaving(true); setError(""); setNotice("");
    try {
      await authenticatedApi<WardAdmin>("/admin/ward-admins", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: name.trim(), phone: phone.trim(), wardIds }) });
      setName(""); setPhone(""); setWardIds([]); setNotice("Ward administrator saved. They can sign in with this phone after verifying an OTP.");
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not save ward administrator."); }
    finally { setSaving(false); }
  }

  return (
    <main className="page-shell">
      <nav className="topbar"><a className="brand" href="/">Effi<span> administration</span></a><div className="nav-actions"><a className="text-link" href="/officer/cases">Case queue</a><a className="text-link" href="/">Home</a></div></nav>
      <section className="content-wrap admin-dashboard">
        <p className="eyebrow">Admin workspace</p>
        <h1>Manage Effi</h1>
        <p className="muted">Configure how citizen reports enter the service area and where cases are routed.</p>
        {error && <div className="panel error-message" role="alert">{error} <button className="button-secondary compact" onClick={() => void load()}>Try again</button></div>}
        {notice && <p className="success-message" role="status">{notice}</p>}
        {loading ? <p className="panel">Loading your workspace…</p> : config && <>
          <section className={`panel sla-alert-panel${slaAlerts.length ? " has-alerts" : ""}`} aria-live="polite">
            <div className="sla-alert-heading"><div><p className="eyebrow">SLA monitoring</p><h2>{slaAlerts.length ? `${slaAlerts.length} overdue case${slaAlerts.length === 1 ? "" : "s"} escalated` : "No overdue escalations"}</h2></div><span className="badge">Updates every minute</span></div>
            {!slaAlerts.length ? <p className="muted">Cases that pass their configured deadline will appear here until they are resolved or closed.</p> : <div className="sla-alert-list">{slaAlerts.map((alert) => <article className="sla-alert-item" key={alert.id}>
              <div><strong>{alert.summary || alert.typeKey?.replaceAll("_", " ") || "Civic issue"}</strong><p className="muted">{alert.wardId || "Ward not set"} · {alert.status.replaceAll("_", " ")} · {alert.assignedWorkerName ? `Worker: ${alert.assignedWorkerName}` : "Worker not assigned"}</p><p className="error-message">Past SLA · escalation level {alert.slaLevel}{alert.escalatedAt ? ` · escalated ${new Date(alert.escalatedAt).toLocaleString()}` : ""}</p></div>
              <a className="button-link compact" href={`/cases/${alert.id}`}>View case →</a>
            </article>)}</div>}
          </section>
          <div className="admin-stat-grid">
            <article className="panel admin-stat"><span>Departments</span><strong>{config.departments.length}</strong></article>
            <article className="panel admin-stat"><span>Report categories</span><strong>{config.reportTypes.length}</strong></article>
            <article className="panel admin-stat"><span>Service areas</span><strong>{config.serviceAreas.length}</strong></article>
          </div>
          {(!config.departments.length || !config.reportTypes.length || !config.serviceAreas.length) && <div className="panel setup-callout"><h2>Finish first-time setup</h2><p className="muted">Citizens can’t choose an issue category or submit a report until departments, categories, and a service area are configured.</p><a className="button-link" href="/admin/routing">Set up report routing →</a></div>}
          <div className="home-card-grid admin-actions-grid">
            <article className="panel home-card"><div><h2>Routing and categories</h2><p className="muted">Add departments, citizen-facing categories, and ward boundaries.</p></div><a className="button-link" href="/admin/routing">Open routing setup →</a></article>
            <article className="panel home-card"><div><h2>Department cases</h2><p className="muted">Review new cases and follow the department workflow.</p></div><a className="button-link" href="/officer/cases">Open case queue →</a></article>
          </div>
          <section className="panel ward-admin-management">
            <p className="eyebrow">Ward access</p>
            <h2>Ward administrators</h2>
            <p className="muted">Add a coordinator by name and phone, then select the wards they may view. They verify that phone with OTP to sign in. Multiple coordinators can cover the same ward.</p>
            {!config.serviceAreas.length ? <p className="hint">Set up ward service areas in Routing before assigning coordinators.</p> : <form className="form-stack" onSubmit={(event) => void saveWardAdmin(event)}>
              <div className="admin-fields"><div><label htmlFor="ward-admin-name">Name</label><input id="ward-admin-name" value={name} onChange={(event) => setName(event.target.value)} minLength={2} maxLength={160} placeholder="Ward coordinator" required /></div><div><label htmlFor="ward-admin-phone">Phone number</label><input id="ward-admin-phone" type="tel" inputMode="tel" value={phone} onChange={(event) => setPhone(event.target.value)} pattern="\+[1-9][0-9]{7,14}" placeholder="+91…" required /></div></div>
              <fieldset className="ward-checkboxes"><legend>Wards this person can view</legend>{config.serviceAreas.map((area) => <label key={area.wardId}><input type="checkbox" checked={wardIds.includes(area.wardId)} onChange={(event) => setWardIds((current) => event.target.checked ? [...current, area.wardId] : current.filter((id) => id !== area.wardId))} />{area.wardId}</label>)}</fieldset>
              <button disabled={saving || !wardIds.length}>{saving ? "Saving…" : "Save ward administrator"}</button>
            </form>}
            <h3 className="ward-admin-list-title">Assigned coordinators</h3>
            {!wardAdmins.length ? <p className="muted">No ward administrators have been added yet.</p> : <ul className="config-list">{wardAdmins.map((admin) => <li key={admin.id}><span><strong>{admin.name || "Unnamed coordinator"}</strong><small>{admin.phone}</small></span><small>{admin.wardIds.length ? admin.wardIds.join(", ") : "No wards assigned"}</small></li>)}</ul>}
          </section>
        </>}
      </section>
    </main>
  );
}
