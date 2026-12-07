"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { publicApi, readSession, roleHomePath, saveSession, type EffiSession } from "../../lib/api";

export default function LoginPage() {
  const router = useRouter();
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [sent, setSent] = useState(false);
  const [resendIn, setResendIn] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const session = readSession();
    if (session) router.replace(roleHomePath(session.user.role));
  }, [router]);

  useEffect(() => {
    if (!resendIn) return;
    const timer = window.setTimeout(() => setResendIn((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [resendIn]);

  async function sendCode() {
    setBusy(true);
    setError("");
    try {
      await publicApi("/auth/otp/request", { method: "POST", body: JSON.stringify({ phone: phone.trim() }) });
      setSent(true);
      setResendIn(30);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send the verification code.");
    } finally {
      setBusy(false);
    }
  }

  async function requestCode(event: FormEvent) {
    event.preventDefault();
    await sendCode();
  }

  async function verifyCode(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const session = await publicApi<EffiSession>("/auth/otp/verify", {
        method: "POST",
        body: JSON.stringify({ phone: phone.trim(), code: otp.trim() }),
      });
      saveSession(session);
      router.replace(roleHomePath(session.user.role));
    } catch (err) {
      setError(err instanceof Error ? err.message : "That code could not be verified.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="page-shell">
      <nav className="topbar"><a className="brand" href="/">Effi<span> civic reports</span></a><a className="text-link" href="/">Home</a></nav>
      <section className="panel auth-panel">
        <p className="eyebrow">Secure phone access</p>
        <h1>{sent ? "Enter your verification code" : "Continue with your phone"}</h1>
        <p className="muted">Citizens can create an account with their phone. Assigned ward officers and field workers use the same one-time code to open their role-specific workspace.</p>
        {!sent ? (
          <form onSubmit={requestCode} className="form-stack">
            <label htmlFor="phone">Phone number</label>
            <input id="phone" autoComplete="tel" inputMode="tel" placeholder="+91 98765 43210" value={phone} onChange={(e) => setPhone(e.target.value)} required />
            <button disabled={busy}>{busy ? "Sending…" : "Send verification code"}</button>
          </form>
        ) : (
          <form onSubmit={verifyCode} className="form-stack">
            <label htmlFor="otp">Verification code</label>
            <input id="otp" autoComplete="one-time-code" inputMode="numeric" placeholder="Enter the code" value={otp} onChange={(e) => setOtp(e.target.value)} required />
            <button disabled={busy}>{busy ? "Checking…" : "Verify and continue"}</button>
            <button className="button-secondary" type="button" disabled={busy || resendIn > 0} onClick={() => void sendCode()}>{resendIn ? `Send another code in ${resendIn}s` : "Resend code"}</button>
            <button className="button-secondary" type="button" onClick={() => { setSent(false); setOtp(""); }}>Change phone number</button>
          </form>
        )}
        {error && <p className="error-message" role="alert">{error}</p>}
        {sent && <p className="hint">In local development, the OTP is printed in the API terminal. The code expires after 10 minutes.</p>}
      </section>
    </main>
  );
}
