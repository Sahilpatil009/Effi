"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { authenticatedApi, readSession } from "../../../lib/api";

type TimelineEvent = { action: string; before: unknown; after: unknown; reason: string; createdAt: string };
type CaseDetails = {
  id: string;
  status: string;
  typeKey: string | null;
  priority: string;
  wardId: string | null;
  locationLat: number | null;
  locationLng: number | null;
  summary: string | null;
  slaDueAt: string | null;
  createdAt: string;
  updatedAt: string;
  assigneeId: string | null;
  assignedWorkerId: string | null;
  assignedWorkerName: string | null;
  mergedIntoId: string | null;
  reports: Array<{ id: string; description: string; aiInterpretation: { summary?: string; recommendedPriority?: string; priorityReason?: string; evidenceRelevance?: string; evidenceQuality?: string; evidenceNotes?: string } | null; sourceChannel: string; createdAt: string; evidence: Array<{ id: string; url: string; kind: string }>; activeLink: { matchScore: number; linkedAt: string } | null }>;
  resolutionProofs: Array<{ id: string; url: string; notes: string; decision: string; reviewedAt: string | null; reviewReason: string | null; capturedAt: string; aiAssessment: { comparison: string; confidence: number; summary: string; limitations: string } | null }>;
  auditLogs: TimelineEvent[];
};
type MergeCandidate = { caseId: string; status: string; summary: string | null; wardId: string | null; distanceMeters: number; createdAt: string };

function statusValue(value: unknown): string | null {
  if (!value || typeof value !== "object" || !("status" in value)) return null;
  const status = (value as { status?: unknown }).status;
  return typeof status === "string" ? status : null;
}

function pretty(value: string | null) {
  return value?.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase()) ?? "Issue";
}

function getCurrentLocation(): Promise<{ latitude: number; longitude: number }> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error("This browser does not support location access."));
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ latitude: coords.latitude, longitude: coords.longitude }),
      () => reject(new Error("Allow location access and make sure GPS is enabled to submit the after-photo.")),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
    );
  });
}

export default function CasePage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const caseId = params.id;
  const [record, setRecord] = useState<CaseDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reply, setReply] = useState("");
  const [replyBusy, setReplyBusy] = useState(false);
  const [replyNotice, setReplyNotice] = useState("");
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmNotice, setConfirmNotice] = useState("");
  const [role, setRole] = useState("");
  const [userId, setUserId] = useState("");
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [proofNotes, setProofNotes] = useState("");
  const [aiComparisonConsent, setAiComparisonConsent] = useState(false);
  const [proofBusy, setProofBusy] = useState(false);
  const [proofNotice, setProofNotice] = useState("");
  const [reviewReason, setReviewReason] = useState("");
  const [reviewBusy, setReviewBusy] = useState(false);
  const [splitReportId, setSplitReportId] = useState("");
  const [splitReason, setSplitReason] = useState("");
  const [splitBusy, setSplitBusy] = useState(false);
  const [mergeCandidates, setMergeCandidates] = useState<MergeCandidate[]>([]);
  const [showMergeOptions, setShowMergeOptions] = useState(false);
  const [mergeTargetId, setMergeTargetId] = useState("");
  const [mergeReason, setMergeReason] = useState("");
  const [mergeBusy, setMergeBusy] = useState(false);

  useEffect(() => {
    const session = readSession();
    if (!session) { router.replace("/login"); return; }
    setRole(session.user.role.toLowerCase());
    setUserId(session.user.id);
    void authenticatedApi<CaseDetails>(`/cases/${encodeURIComponent(caseId)}`)
      .then((loaded) => {
        setRecord(loaded);
        if (loaded.id !== caseId) router.replace(`/cases/${encodeURIComponent(loaded.id)}`);
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : "Could not load this case.");
        if (!readSession()) router.replace("/login");
      })
      .finally(() => setLoading(false));
  }, [caseId, router]);

  async function refreshCase() {
    const updated = await authenticatedApi<CaseDetails>(`/cases/${encodeURIComponent(caseId)}`);
    setRecord(updated);
  }

  async function submitResolutionProof() {
    if (!proofFile) { setError("Choose a clear after-photo before submitting."); return; }
    if (proofNotes.trim().length < 10) { setError("Add at least 10 characters describing the completed work."); return; }
    setProofBusy(true); setError(""); setProofNotice("Getting your location…");
    try {
      const location = await getCurrentLocation();
      setProofNotice("Uploading after-photo securely…");
      const evidence = await authenticatedApi<{ url: string; publicId: string; latitude: number; longitude: number; capturedAt: string }>(`/uploads/evidence?latitude=${location.latitude}&longitude=${location.longitude}`, { method: "POST", headers: { "Content-Type": proofFile.type }, body: proofFile });
      setProofNotice("Submitting evidence for supervisor review…");
      await authenticatedApi(`/cases/${encodeURIComponent(caseId)}/resolution-proof`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...evidence, notes: proofNotes.trim(), reason: "Ward officer submitted after-photo for verification", aiComparisonConsent }) });
      setProofFile(null); setProofNotes(""); setAiComparisonConsent(false);
      await refreshCase();
      setProofNotice("After-photo submitted. The case is waiting for your ward officer to review it.");
    } catch (err) { setError(err instanceof Error ? err.message : "Could not submit the after-photo."); setProofNotice(""); }
    finally { setProofBusy(false); }
  }

  async function reviewProof(decision: "approve" | "reject") {
    if (reviewReason.trim().length < 3) { setError("Enter a reason for your review decision."); return; }
    setReviewBusy(true); setError(""); setProofNotice("");
    try {
      await authenticatedApi(`/cases/${encodeURIComponent(caseId)}/resolution-review`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision, reason: reviewReason.trim() }) });
      setReviewReason(""); await refreshCase();
      setProofNotice(decision === "approve" ? "Resolution verified. The citizen can confirm the fix." : "Evidence rejected. The case returned to work in progress.");
    } catch (err) { setError(err instanceof Error ? err.message : "Could not submit the review."); }
    finally { setReviewBusy(false); }
  }

  async function splitReport(reportId: string) {
    if (splitReason.trim().length < 10) { setError("Explain why this report belongs in a separate case (at least 10 characters)."); return; }
    setSplitBusy(true); setError(""); setProofNotice("");
    try {
      const result = await authenticatedApi<{ newCaseId: string }>(`/officer/cases/${encodeURIComponent(caseId)}/split`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reportId, reason: splitReason.trim() }) });
      router.push(`/cases/${result.newCaseId}`);
    } catch (err) { setError(err instanceof Error ? err.message : "Could not split this report into a new case."); }
    finally { setSplitBusy(false); }
  }

  async function findMergeCandidates() {
    setShowMergeOptions(true); setError("");
    try {
      const candidates = await authenticatedApi<MergeCandidate[]>(`/officer/cases/${encodeURIComponent(caseId)}/merge-candidates`);
      setMergeCandidates(candidates);
    } catch (err) { setError(err instanceof Error ? err.message : "Could not find matching cases."); }
  }

  async function mergeWithTarget() {
    if (!mergeTargetId || mergeReason.trim().length < 10) { setError("Choose a target case and explain why the cases are the same issue."); return; }
    setMergeBusy(true); setError("");
    try {
      const result = await authenticatedApi<{ targetCaseId: string }>(`/officer/cases/${encodeURIComponent(caseId)}/merge`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ targetCaseId: mergeTargetId, reason: mergeReason.trim() }) });
      router.push(`/cases/${result.targetCaseId}`);
    } catch (err) { setError(err instanceof Error ? err.message : "Could not merge these cases."); }
    finally { setMergeBusy(false); }
  }

  async function sendReply() {
    if (reply.trim().length < 10) { setError("Please provide at least 10 characters of detail."); return; }
    setReplyBusy(true); setError(""); setReplyNotice("");
    try {
      await authenticatedApi(`/cases/${encodeURIComponent(caseId)}/transition`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ toStatus: "NEW", reason: `Citizen response: ${reply.trim()}` }) });
      setReply(""); setReplyNotice("Your reply was sent to the department.");
      const updated = await authenticatedApi<CaseDetails>(`/cases/${encodeURIComponent(caseId)}`);
      setRecord(updated);
    } catch (err) { setError(err instanceof Error ? err.message : "Could not send your reply."); }
    finally { setReplyBusy(false); }
  }

  async function confirmFix(decision: "FIXED" | "STILL_THERE") {
    setConfirmBusy(true); setError(""); setConfirmNotice("");
    try {
      await authenticatedApi(`/cases/${encodeURIComponent(caseId)}/confirm-fix`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision }) });
      const updated = await authenticatedApi<CaseDetails>(`/cases/${encodeURIComponent(caseId)}`);
      setRecord(updated);
      setConfirmNotice(decision === "FIXED" ? "Thanks for confirming the issue is fixed." : "The case has been reopened for more work.");
    } catch (err) { setError(err instanceof Error ? err.message : "Could not record your confirmation."); }
    finally { setConfirmBusy(false); }
  }

  const resolvedAt = record?.auditLogs.find((event) => event.action === "STATUS_TRANSITION" && statusValue(event.after) === "RESOLVED")?.createdAt;
  const alreadyConfirmed = record?.auditLogs.some((event) => event.action === "CITIZEN_FIX_CONFIRMED");
  const confirmationOpen = Boolean(resolvedAt && Date.now() - new Date(resolvedAt).getTime() <= 72 * 60 * 60 * 1000);

  return (
    <main className="page-shell">
      <nav className="topbar"><a className="brand" href="/">Effi<span> case workspace</span></a><a className="text-link" href={role === "worker" ? "/worker" : role === "ward_admin" ? "/ward" : role === "officer" || role === "supervisor" || role === "admin" ? "/officer/cases" : "/my-reports"}>{role === "worker" ? "← My assigned work" : role === "ward_admin" ? "← Ward dashboard" : role === "officer" || role === "supervisor" || role === "admin" ? "← Case queue" : "← My reports"}</a></nav>
      <section className="content-wrap">
        {loading && <p className="panel">Loading case updates…</p>}
        {!loading && error && <div className="panel error-message" role="alert">{error}</div>}
        {!loading && record && <>
          <p className="eyebrow">Case updates</p>
          <div className="panel case-summary">
            <div className="report-heading"><div><h1>{pretty(record.typeKey)}</h1><p className="muted">{record.summary}</p></div><span className="badge">{pretty(record.status)}</span></div>
            <div className="case-facts">
              <p><strong>Priority</strong><span>{pretty(record.priority)}</span></p>
              {record.wardId && <p><strong>Ward</strong><span>{record.wardId}</span></p>}
              {record.locationLat !== null && record.locationLng !== null && <p><strong>Reported location</strong><a className="text-link" href={`https://www.google.com/maps/search/?api=1&query=${record.locationLat},${record.locationLng}`} target="_blank" rel="noreferrer">Open pin in maps →</a></p>}
              {record.assignedWorkerName && <p><strong>Assigned worker</strong><span>{record.assignedWorkerName}</span></p>}
              <p><strong>Reported</strong><span>{new Date(record.createdAt).toLocaleString()}</span></p>
              {record.slaDueAt && <p><strong>Target response</strong><span>{new Date(record.slaDueAt).toLocaleString()}</span></p>}
            </div>
          </div>

          {(role === "officer" || role === "supervisor" || role === "admin") && ["NEW", "NEEDS_INFO", "ASSIGNED", "UNDER_INSPECTION", "REOPENED"].includes(record.status) && <section className="merge-panel">
            {!showMergeOptions ? <button className="button-secondary compact" onClick={() => void findMergeCandidates()}>Find cases to merge</button> : <div className="panel merge-panel-inner"><div className="merge-heading"><div><h2>Merge duplicate cases</h2><p className="muted">Choose which case should remain open. Cases must be within 500 meters and share a category and department.</p></div><button className="button-secondary compact" onClick={() => setShowMergeOptions(false)}>Close</button></div>
              {!mergeCandidates.length ? <p className="muted">No matching cases are available to merge.</p> : <div className="merge-candidate-list">{mergeCandidates.map((candidate) => <button type="button" className={`merge-candidate${mergeTargetId === candidate.caseId ? " selected" : ""}`} key={candidate.caseId} onClick={() => setMergeTargetId(candidate.caseId)}><strong>{pretty(candidate.status)} · {candidate.wardId ?? "Ward not set"}</strong><span>{candidate.summary ?? "No summary"}</span><small>{candidate.distanceMeters} m away · {candidate.caseId}</small></button>)}</div>}
              {mergeTargetId && <div className="split-form"><label htmlFor="merge-reason">Why are these the same issue?</label><textarea id="merge-reason" rows={3} maxLength={1000} value={mergeReason} onChange={(event) => setMergeReason(event.target.value)} placeholder="Explain the match and why one case should remain open…" /><button disabled={mergeBusy} onClick={() => void mergeWithTarget()}>{mergeBusy ? "Merging…" : "Confirm merge"}</button></div>}
            </div>}
          </section>}

          {(role === "officer" || role === "supervisor" || role === "admin") && record.reports.some((report) => report.aiInterpretation) && <section className="timeline-section"><h2>AI advisory notes</h2><p className="muted">Suggestions only. The department sets priority and makes all case decisions.</p><div className="report-list">{record.reports.filter((report) => report.aiInterpretation).map((report) => <article className="panel" key={`ai-${report.id}`}><p><strong>{report.aiInterpretation?.summary}</strong></p><p>Suggested priority: {pretty(report.aiInterpretation?.recommendedPriority ?? "normal")} · {report.aiInterpretation?.priorityReason}</p><p>Photo assessment: {pretty(report.aiInterpretation?.evidenceRelevance ?? "unreviewed")} / {pretty(report.aiInterpretation?.evidenceQuality ?? "unreviewed")} · {report.aiInterpretation?.evidenceNotes}</p></article>)}</div></section>}

          {record.reports.some((report) => report.evidence.length > 0) && <section className="timeline-section"><h2>Original report photos</h2><div className="proof-list">{record.reports.flatMap((report) => report.evidence.map((photo) => <article className="panel proof-card" key={photo.id}><a href={photo.url} target="_blank" rel="noreferrer"><img src={photo.url} alt="Original photo attached to the civic report" /></a><p className="muted">{pretty(photo.kind)}</p></article>))}</div></section>}

          <section className="timeline-section">
            <h2>Status history</h2>
            <ol className="timeline">
              <li className="timeline-item"><span className="timeline-dot" /><div><strong>Report received</strong><p className="muted">{new Date(record.createdAt).toLocaleString()}</p></div></li>
              {record.auditLogs.filter((event) => event.action === "STATUS_TRANSITION").map((event, index) => (
                <li className="timeline-item" key={`${event.createdAt}-${index}`}><span className="timeline-dot" /><div><strong>{pretty(statusValue(event.after) ?? "Update")}</strong><p className="muted">{new Date(event.createdAt).toLocaleString()}</p></div></li>
              ))}
            </ol>
          </section>

          {(role === "officer" || role === "supervisor" || role === "admin") && record.reports.some((report) => report.activeLink) && <section className="timeline-section"><h2>Linked reports</h2><div className="report-list">{record.reports.filter((report) => report.activeLink).map((report) => (
            <article className="panel linked-report-card" key={report.id}>
              <div><span className="badge">Linked · {Math.round(report.activeLink!.matchScore * 100)}% match</span><p>{report.description}</p>{report.aiInterpretation && <p className="muted">AI suggestion: {report.aiInterpretation.summary} Priority: {report.aiInterpretation.recommendedPriority ?? "normal"}. {report.aiInterpretation.priorityReason ?? ""} Photo: {report.aiInterpretation.evidenceRelevance ?? "unreviewed"} / {report.aiInterpretation.evidenceQuality ?? "unreviewed"}.</p>}<p className="muted">Added {new Date(report.activeLink!.linkedAt).toLocaleString()} · via {report.sourceChannel.toLowerCase()}</p>{report.evidence[0] && <a className="text-link" href={report.evidence[0].url} target="_blank" rel="noreferrer">View photo →</a>}</div>
              <button className="button-secondary compact" disabled={splitBusy} onClick={() => { setSplitReportId(splitReportId === report.id ? "" : report.id); setSplitReason(""); }}>Split into separate case</button>
              {splitReportId === report.id && <div className="split-form"><label htmlFor={`split-reason-${report.id}`}>Why should this be a separate case?</label><textarea id={`split-reason-${report.id}`} rows={3} maxLength={1000} value={splitReason} onChange={(event) => setSplitReason(event.target.value)} placeholder="Explain why this is a different issue…" /><button className="compact" disabled={splitBusy} onClick={() => void splitReport(report.id)}>{splitBusy ? "Splitting…" : "Confirm split"}</button></div>}
            </article>
          ))}</div></section>}

          {record.status === "NEEDS_INFO" && <section className="panel citizen-reply"><h2>More information is needed</h2><p>{[...record.auditLogs].reverse().find((event) => event.action === "STATUS_TRANSITION" && statusValue(event.after) === "NEEDS_INFO")?.reason ?? "Please add the details requested by the department."}</p><label htmlFor="citizen-reply">Your reply</label><textarea id="citizen-reply" minLength={10} maxLength={2000} rows={4} value={reply} onChange={(event) => setReply(event.target.value)} placeholder="Add the requested information…" /><button disabled={replyBusy} onClick={() => void sendReply()}>{replyBusy ? "Sending…" : "Send reply"}</button>{replyNotice && <p className="success-message" role="status">{replyNotice}</p>}</section>}

          {record.status === "RESOLVED" && <section className="panel citizen-reply"><h2>Was the issue fixed?</h2><p className="muted">Confirm the repair or tell the department the issue is still there. You have 72 hours after staff approval to respond.</p>{alreadyConfirmed ? <p className="success-message">You have confirmed this fix.</p> : confirmationOpen ? <div className="case-actions"><button disabled={confirmBusy} onClick={() => void confirmFix("FIXED")}>Yes, it’s fixed</button><button className="button-secondary" disabled={confirmBusy} onClick={() => void confirmFix("STILL_THERE")}>Still there</button></div> : <p className="muted">The 72-hour response window has closed.</p>}{confirmNotice && <p className="success-message" role="status">{confirmNotice}</p>}</section>}

          {record.status === "WORK_IN_PROGRESS" && ((record.wardId && role === "worker" && record.assignedWorkerId === userId) || (!record.wardId && (role === "admin" || (role === "officer" && record.assigneeId === userId)))) && <section className="panel citizen-reply"><h2>Submit completed work for ward review</h2><p className="muted">Take a fresh after-photo at the case location. GPS must be within 100 metres of the report pin. Your ward officer will review the evidence and decide whether to mark the case resolved.</p><label htmlFor="after-photo">After-photo</label><input id="after-photo" type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => setProofFile(event.target.files?.[0] ?? null)} /><label htmlFor="proof-notes">Work completed</label><textarea id="proof-notes" minLength={10} maxLength={2000} rows={4} value={proofNotes} onChange={(event) => setProofNotes(event.target.value)} placeholder="Describe the repair or cleanup…" /><label className="ai-consent"><input type="checkbox" checked={aiComparisonConsent} onChange={(event) => setAiComparisonConsent(event.target.checked)} />If Groq AI is configured, compare the before and after photos and show an advisory result. Both photos and these work notes will be sent to Groq for this comparison.</label><button type="button" onClick={() => void submitResolutionProof()} disabled={proofBusy}>{proofBusy ? "Submitting…" : "Submit after-photo"}</button>{proofNotice && <p className="hint" role="status">{proofNotice}</p>}</section>}

          {record.status === "RESOLUTION_PENDING_VERIFICATION" && ((record.wardId && role === "ward_admin" && record.assigneeId === userId) || (!record.wardId && (role === "supervisor" || role === "admin"))) && <section className="panel citizen-reply"><h2>{record.wardId ? "Ward officer review" : "Supervisor review"}</h2><p className="muted">Review the after-photo, GPS capture and work notes. The worker who submitted the evidence cannot approve it.</p><label htmlFor="review-reason">Review reason</label><textarea id="review-reason" minLength={3} maxLength={1000} rows={3} value={reviewReason} onChange={(event) => setReviewReason(event.target.value)} placeholder="Explain your verification decision…" /><div className="case-actions"><button disabled={reviewBusy} onClick={() => void reviewProof("approve")}>{reviewBusy ? "Saving…" : "Mark case resolved"}</button><button className="button-secondary" disabled={reviewBusy} onClick={() => void reviewProof("reject")}>Return to worker</button></div></section>}
          {proofNotice && <p className="success-message" role="status">{proofNotice}</p>}

          {record.resolutionProofs.length > 0 && <section className="timeline-section"><h2>Resolution evidence</h2><div className="proof-list">{record.resolutionProofs.map((proof) => (
            <article className="panel proof-card" key={proof.id}>
              <a href={proof.url} target="_blank" rel="noreferrer"><img src={proof.url} alt="Photo submitted as resolution evidence" /></a>
              <div><span className="badge">{pretty(proof.decision)}</span><p>{proof.notes}</p><p className="muted">Submitted {new Date(proof.capturedAt).toLocaleString()}{proof.reviewedAt ? ` · reviewed ${new Date(proof.reviewedAt).toLocaleString()}` : ""}</p>{proof.reviewReason && <p className="muted">Review: {proof.reviewReason}</p>}</div>
              {proof.aiAssessment && <div className="ai-proof-assessment"><strong>AI photo comparison · advisory</strong><p>{pretty(proof.aiAssessment.comparison)} · confidence {Math.round(proof.aiAssessment.confidence * 100)}%</p><p>{proof.aiAssessment.summary}</p><small>{proof.aiAssessment.limitations}</small></div>}
            </article>
          ))}</div></section>}
        </>}
      </section>
    </main>
  );
}
