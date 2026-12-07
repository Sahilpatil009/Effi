"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { authenticatedApi, publicApi, readSession, roleHomePath } from "../../lib/api";
import LocationPicker, { type PickedLocation } from "./location-picker";

type ReportType = { key: string; label: string };
type Coordinates = { latitude: number; longitude: number };
type UploadedEvidence = Coordinates & { url: string; publicId: string; capturedAt: string };
type DuplicateMatch = { caseId: string; status: string; typeKey: string | null; matchScore: number; distanceMeters: number; approximateLocation: Coordinates; sameCitizenReport: boolean };
type AiAssessment = { summary: string; categoryFit: "fits" | "uncertain" | "does_not_fit"; recommendedPriority: string; priorityReason: string; evidenceRelevance: "relevant" | "uncertain" | "unrelated"; evidenceQuality: string; evidenceNotes: string; followUpQuestion: string; needsMoreInfo: boolean };

function locate(): Promise<Coordinates> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error("This browser does not support location access."));
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ latitude: coords.latitude, longitude: coords.longitude }),
      (error) => reject(new Error(error.code === 1 ? "Allow location access in your browser to submit a report." : "Could not get your location. Check GPS/location settings and try again.")),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
    );
  });
}

export default function ReportPage() {
  const router = useRouter();
  const [types, setTypes] = useState<ReportType[]>([]);
  const [typesLoading, setTypesLoading] = useState(true);
  const [typesError, setTypesError] = useState("");
  const [typeKey, setTypeKey] = useState("");
  const [description, setDescription] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [location, setLocation] = useState<Coordinates | null>(null);
  const [evidence, setEvidence] = useState<UploadedEvidence | null>(null);
  const [matches, setMatches] = useState<DuplicateMatch[]>([]);
  const [aiAssessment, setAiAssessment] = useState<AiAssessment | null>(null);
  const [aiReviewToken, setAiReviewToken] = useState<string | null>(null);
  const [aiConfirmed, setAiConfirmed] = useState(false);
  const [allowAiAnalysis, setAllowAiAnalysis] = useState(false);
  const [aiReviewRequested, setAiReviewRequested] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const session = readSession();
    if (!session) { router.replace("/login"); return; }
    if (session.user.role.toLowerCase() !== "citizen") { router.replace(roleHomePath(session.user.role)); return; }
    void loadTypes();
  }, [router]);

  async function loadTypes() {
    setTypesLoading(true);
    setTypesError("");
    try {
      const result = await publicApi<ReportType[]>("/report-types");
      setTypes(result);
      if (result[0]) setTypeKey((current) => current || result[0].key);
    } catch (err) {
      setTypesError(err instanceof Error ? err.message : "Could not load issue categories.");
    } finally { setTypesLoading(false); }
  }

  function invalidateReview() {
    setLocation(null); setEvidence(null); setMatches([]); setReviewing(false); setMessage(""); setAiAssessment(null); setAiReviewToken(null); setAiConfirmed(false); setAiReviewRequested(false);
  }

  function chooseIssueLocation(next: PickedLocation) {
    invalidateReview();
    setLocation(next);
    setError("");
  }

  async function useCurrentLocation() {
    setError("");
    try { chooseIssueLocation(await locate()); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not read your current location."); }
  }

  async function reviewMatches(event: FormEvent) {
    event.preventDefault();
    if (!file) { setError("Choose a photo of the issue before submitting."); return; }
    if (!location) { setError("Choose where the issue is on the map before continuing."); return; }
    setBusy(true); setError(""); setMessage("Uploading your photo securely…");
    try {
      const evidence = await authenticatedApi<UploadedEvidence>(`/uploads/evidence?latitude=${location.latitude}&longitude=${location.longitude}`, {
        method: "POST", headers: { "Content-Type": file.type }, body: file,
      });
      const report = { typeKey, description, ...location, evidence };
      const ai = allowAiAnalysis
        ? await authenticatedApi<{ available: boolean; assessment: AiAssessment | null; reviewToken: string | null }>("/reports/analyze", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(report),
        })
        : { available: false, assessment: null, reviewToken: null };
      if (allowAiAnalysis) setMessage("Preparing an AI review of the report…");
      setAiReviewRequested(allowAiAnalysis);
      setMessage("Checking nearby active cases…");
      const matches = await authenticatedApi<DuplicateMatch[]>("/reports/duplicates", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(report) });
      setLocation(location); setEvidence(evidence); setMatches(matches); setReviewing(true);
      setAiAssessment(ai.assessment); setAiReviewToken(ai.reviewToken);
      setMessage(matches.length ? "Review the AI notes and possible matches before submitting." : "No likely nearby match found. Review the AI notes before submitting.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not check for similar cases.");
      setMessage("");
    } finally { setBusy(false); }
  }

  async function submitReport(linkToCaseId?: string) {
    if (!location || !evidence) { setError("Review possible matches before submitting."); return; }
    if (!aiConfirmed) { setError("Review the report summary and confirm it before submitting."); return; }
    setBusy(true); setError(""); setMessage("Submitting your report…");
    try {
      const result = await authenticatedApi<{ caseId: string; linkedToExisting: boolean }>("/reports", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ typeKey, description, ...location, evidence, ...(aiReviewToken ? { aiReviewToken } : {}), ...(!allowAiAnalysis ? { aiReviewDeclined: true } : {}), ...(linkToCaseId ? { linkToCaseId } : {}) }),
      });
      setMessage(result.linkedToExisting ? "Your report was added to the existing case." : "Report submitted as a new case.");
      router.push(`/cases/${result.caseId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not submit your report.");
      setMessage("");
    } finally { setBusy(false); }
  }

  return (
    <main className="page-shell">
      <nav className="topbar"><a className="brand" href="/">Effi<span> citizen portal</span></a><a className="text-link" href="/my-reports">My reports</a></nav>
      <section className="panel auth-panel report-form-panel">
        <p className="eyebrow">New civic issue</p>
        <h1>Report an issue</h1>
        <p className="muted">Describe what needs attention, add a photo, and pin the place where the issue is happening.</p>
        {!reviewing && <form onSubmit={(event) => void reviewMatches(event)} className="form-stack">
          <label htmlFor="category">Issue category</label>
          <select id="category" aria-describedby="category-help" value={typeKey} onChange={(event) => { setTypeKey(event.target.value); invalidateReview(); }} required disabled={typesLoading || !types.length}>
            {typesLoading && <option value="">Loading categories…</option>}
            {!typesLoading && !types.length && <option value="">No categories configured yet</option>}
            {types.map((type) => <option key={type.key} value={type.key}>{type.label}</option>)}
          </select>
          <p id="category-help" className="hint">{typesLoading ? "Loading categories from Effi…" : typesError ? <>{typesError} <button type="button" className="button-secondary compact" onClick={() => void loadTypes()}>Reload categories</button></> : !types.length ? "The category list is empty. An administrator must set up a department and report categories in Admin → Routing before citizens can select an issue." : "Choose the category that best describes the issue."}</p>
          <label htmlFor="description">What is the issue?</label>
          <textarea id="description" minLength={10} maxLength={5000} rows={6} placeholder="Describe the location and what is wrong…" value={description} onChange={(event) => { setDescription(event.target.value); invalidateReview(); }} required />
          <label htmlFor="issue-map">Issue location</label>
          <p className="hint">Click the map where the issue is, or drag the pin to adjust it. This is the report location; device location is optional.</p>
          <div id="issue-map"><LocationPicker value={location} onChange={chooseIssueLocation} /></div>
          <div className="location-picker-actions"><button type="button" className="button-secondary compact" onClick={() => void useCurrentLocation()}>Use my current location</button>{location && <span className="hint">Pinned: {location.latitude.toFixed(5)}, {location.longitude.toFixed(5)}</span>}</div>
          <label htmlFor="photo">Photo evidence</label>
          <input id="photo" type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => { setFile(event.target.files?.[0] ?? null); invalidateReview(); }} required />
          <p className="hint">JPEG, PNG, or WebP; up to 10 MB. Make sure the map pin marks the issue itself, even if you’re reporting it later.</p>
          <label className="inline-choice"><input type="checkbox" checked={allowAiAnalysis} onChange={(event) => setAllowAiAnalysis(event.target.checked)} />Allow optional AI review. If enabled on this server, my report text and photo will be sent to Groq for suggestions. Staff still make all decisions.</label>
          <button disabled={busy || typesLoading || !types.length || !typeKey || !location}>{busy ? "Please wait…" : "Check for similar cases"}</button>
        </form>}
        {reviewing && <section className="duplicate-review">
          <article className="panel">
            <h2>AI report review</h2>
            {aiAssessment ? <>
              <p><strong>Summary:</strong> {aiAssessment.summary}</p>
              <p><strong>Category check:</strong> {aiAssessment.categoryFit.replaceAll("_", " ")}</p>
              <p><strong>Suggested priority:</strong> {aiAssessment.recommendedPriority} — {aiAssessment.priorityReason}</p>
              <p><strong>Photo check:</strong> {aiAssessment.evidenceRelevance.replaceAll("_", " ")}, {aiAssessment.evidenceQuality.replaceAll("_", " ")}. {aiAssessment.evidenceNotes}</p>
              {aiAssessment.followUpQuestion && <p><strong>Suggested clarification:</strong> {aiAssessment.followUpQuestion}</p>}
              {aiAssessment.needsMoreInfo && <p className="hint">The AI thinks more detail may help. You can edit your report or continue if the summary is accurate.</p>}
            </> : <p className="muted">{aiReviewRequested ? "AI review is unavailable. Please check that your description and photo accurately show the issue." : "You chose not to use AI review. Please check that your description and photo accurately show the issue."}</p>}
            <label className="inline-choice"><input type="checkbox" checked={aiConfirmed} onChange={(event) => { setAiConfirmed(event.target.checked); setError(""); }} /> I reviewed this summary and confirm it describes my report.</label>
          </article>
          <div className="duplicate-review-heading"><div><h2>Review possible matches</h2><p className="muted">You decide whether this is the same issue. If it is a different problem, create a separate case.</p></div><button className="button-secondary compact" disabled={busy} onClick={() => invalidateReview()}>Edit report</button></div>
          {matches.length === 0 ? <p className="panel muted">No likely nearby active case was found.</p> : <div className="duplicate-list">{matches.map((match) => <article className="panel duplicate-card" key={match.caseId}>
            <div><span className="badge">{match.sameCitizenReport ? "You already reported this case" : "Possible match"}</span><p><strong>{match.typeKey?.replaceAll("_", " ") ?? "Civic issue"}</strong> · {match.status.replaceAll("_", " ")}</p><p className="muted">About {match.distanceMeters} m away · match score {Math.round(match.matchScore * 100)}%</p></div>
            <button className="button-secondary compact" disabled={busy || !aiConfirmed} onClick={() => void submitReport(match.caseId)}>{busy ? "Submitting…" : "Add my report to this case"}</button>
          </article>)}</div>}
          <div className="case-actions"><button disabled={busy || !aiConfirmed} onClick={() => void submitReport()}>{busy ? "Submitting…" : "Create a separate case"}</button></div>
        </section>}
        {message && <p className="hint" role="status">{message}</p>}
        {error && <p className="error-message" role="alert">{error}</p>}
      </section>
    </main>
  );
}
