"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { authenticatedApi, readSession, roleHomePath } from "../../../lib/api";

type Department = { id: string; name: string };
type ReportType = { key: string; label: string; defaultPriority: string; slaHours: number; defaultDepartmentId: string | null };
type ServiceArea = { wardId: string; departmentId: string; boundary: { type: "Polygon"; coordinates: number[][][] } };
type Config = { departments: Department[]; reportTypes: ReportType[]; serviceAreas: ServiceArea[] };

export default function AdminRoutingPage() {
  const router = useRouter();
  const [config, setConfig] = useState<Config>({ departments: [], reportTypes: [], serviceAreas: [] });
  const [departmentName, setDepartmentName] = useState("");
  const [typeKey, setTypeKey] = useState("");
  const [typeLabel, setTypeLabel] = useState("");
  const [priority, setPriority] = useState("normal");
  const [slaHours, setSlaHours] = useState("72");
  const [defaultDepartmentId, setDefaultDepartmentId] = useState("");
  const [wardId, setWardId] = useState("");
  const [areaDepartmentId, setAreaDepartmentId] = useState("");
  const [polygon, setPolygon] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    const session = readSession();
    if (!session) { router.replace("/login"); return; }
    if (session.user.role.toLowerCase() !== "admin") { router.replace(roleHomePath(session.user.role)); return; }
    try {
      const result = await authenticatedApi<Config>("/admin/routing/config");
      setConfig(result);
      setError("");
    } catch (err) { setError(err instanceof Error ? err.message : "Could not load routing configuration."); }
    finally { setLoading(false); }
  }, [router]);

  useEffect(() => { void load(); }, [load]);

  async function save(path: string, payload: unknown, success: string): Promise<boolean> {
    setBusy(true); setError(""); setNotice("");
    try {
      await authenticatedApi(path, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      setNotice(success);
      await load();
      return true;
    } catch (err) { setError(err instanceof Error ? err.message : "Could not save this setting."); }
    finally { setBusy(false); }
    return false;
  }

  async function addDepartment(event: FormEvent) {
    event.preventDefault();
    if (await save("/admin/departments", { name: departmentName.trim() }, "Department saved.")) setDepartmentName("");
  }

  async function addReportType(event: FormEvent) {
    event.preventDefault();
    if (await save("/admin/report-types", {
      key: typeKey.trim().toLowerCase().replaceAll(" ", "_"), label: typeLabel.trim(),
      defaultPriority: priority, slaHours: Number(slaHours), defaultDepartmentId: defaultDepartmentId || null,
      evidenceRules: {}, priorityRules: { keywordOverrides: [] },
    }, "Report category saved.")) { setTypeKey(""); setTypeLabel(""); }
  }

  async function addServiceArea(event: FormEvent) {
    event.preventDefault();
    let boundary: unknown;
    try { boundary = JSON.parse(polygon); }
    catch { setError("Boundary must be valid GeoJSON Polygon JSON."); return; }
    if (await save("/admin/service-areas", { wardId: wardId.trim(), departmentId: areaDepartmentId, boundary }, "Service area saved.")) { setWardId(""); setPolygon(""); }
  }

  return (
    <main className="page-shell">
      <nav className="topbar"><a className="brand" href="/">Effi<span> administration</span></a><a className="text-link" href="/">Home</a></nav>
      <section className="content-wrap admin-content">
        <p className="eyebrow">System setup</p>
        <h1>Routing configuration</h1>
        <p className="muted">Set up departments, citizen report categories, and ward boundaries. New reports are routed using these settings.</p>
        {notice && <p className="success-message" role="status">{notice}</p>}
        {error && <div className="panel error-message" role="alert">{error} <button className="button-secondary compact" onClick={() => void load()}>Reload</button></div>}
        {loading ? <p className="panel">Loading configuration…</p> : <>
          <div className="admin-grid">
            <section className="panel admin-card">
              <h2>Departments</h2>
              <form className="form-stack" onSubmit={(event) => void addDepartment(event)}>
                <label htmlFor="department-name">Department name</label><input id="department-name" value={departmentName} onChange={(event) => setDepartmentName(event.target.value)} minLength={2} maxLength={160} placeholder="Roads and Public Works" required />
                <button disabled={busy}>Add department</button>
              </form>
              <ul className="config-list">{config.departments.map((department) => <li key={department.id}><span>{department.name}</span><code>{department.id}</code></li>)}</ul>
            </section>

            <section className="panel admin-card">
              <h2>Report categories</h2>
              <form className="form-stack" onSubmit={(event) => void addReportType(event)}>
                <label htmlFor="type-key">Category key</label><input id="type-key" value={typeKey} onChange={(event) => setTypeKey(event.target.value)} pattern="[a-zA-Z0-9_ ]+" placeholder="open_pothole" required />
                <label htmlFor="type-label">Citizen-facing name</label><input id="type-label" value={typeLabel} onChange={(event) => setTypeLabel(event.target.value)} minLength={2} maxLength={160} placeholder="Open pothole" required />
                <div className="admin-fields"><div><label htmlFor="type-priority">Default priority</label><select id="type-priority" value={priority} onChange={(event) => setPriority(event.target.value)}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option></select></div><div><label htmlFor="sla-hours">SLA hours</label><input id="sla-hours" type="number" min="1" max="8760" value={slaHours} onChange={(event) => setSlaHours(event.target.value)} required /></div></div>
                <label htmlFor="default-department">Default department (optional)</label><select id="default-department" value={defaultDepartmentId} onChange={(event) => setDefaultDepartmentId(event.target.value)}><option value="">Use ward department</option>{config.departments.map((department) => <option value={department.id} key={department.id}>{department.name}</option>)}</select>
                <button disabled={busy || !config.departments.length}>Add or update category</button>
                {!config.departments.length && <p className="hint">Create a department first.</p>}
              </form>
              <ul className="config-list">{config.reportTypes.map((type) => <li key={type.key}><span>{type.label} <small>({type.key})</small></span><small>{type.slaHours}h · {type.defaultPriority}</small></li>)}</ul>
            </section>

            <section className="panel admin-card admin-wide">
              <h2>Ward service areas</h2>
              <p className="muted">Paste a GeoJSON Polygon. Coordinates use `[longitude, latitude]` and each ring must start and end at the same point.</p>
              <form className="form-stack" onSubmit={(event) => void addServiceArea(event)}>
                <div className="admin-fields"><div><label htmlFor="ward-id">Ward ID / name</label><input id="ward-id" value={wardId} onChange={(event) => setWardId(event.target.value)} minLength={1} maxLength={80} placeholder="Ward 1" required /></div><div><label htmlFor="area-department">Department</label><select id="area-department" value={areaDepartmentId} onChange={(event) => setAreaDepartmentId(event.target.value)} required><option value="">Choose a department</option>{config.departments.map((department) => <option value={department.id} key={department.id}>{department.name}</option>)}</select></div></div>
                <label htmlFor="polygon">Polygon JSON</label><textarea id="polygon" rows={7} value={polygon} onChange={(event) => setPolygon(event.target.value)} placeholder={'{\n  "type": "Polygon",\n  "coordinates": [[[longitude, latitude], [longitude, latitude], [longitude, latitude], [longitude, latitude]]] \n}'} required />
                <button disabled={busy || !config.departments.length}>Add or update service area</button>
              </form>
              <ul className="config-list">{config.serviceAreas.map((area) => <li key={area.wardId}><span>{area.wardId}</span><small>{config.departments.find((department) => department.id === area.departmentId)?.name ?? "Department"}</small></li>)}</ul>
            </section>
          </div>
        </>}
      </section>
    </main>
  );
}
