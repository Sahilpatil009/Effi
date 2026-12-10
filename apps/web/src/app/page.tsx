"use client";

import { useEffect, useState } from "react";
import { clearSession, readSession, roleHomePath, signOut } from "../lib/api";

type PortalLink = { href: string; title: string; description: string; action: string };

export default function HomePage() {
  const [role, setRole] = useState("");
  const [name, setName] = useState("");
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const user = readSession()?.user;
    if (user) {
      setRole(user.role.toLowerCase());
      setName(user.name?.trim() || "");
    }
    setReady(true);
  }, []);

  async function handleSignOut() {
    await signOut();
    clearSession();
    setRole("");
    setName("");
  }

  const staff = ["officer", "supervisor"].includes(role);
  const wardAdmin = role === "ward_admin";
  const links: PortalLink[] = role === "admin"
    ? [
      { href: "/admin", title: "Admin dashboard", description: "Check system setup and open routing configuration.", action: "Open dashboard" },
      { href: "/officer/cases", title: "Case operations", description: "Review department cases and their progress.", action: "Open case queue" },
      { href: "/admin/routing", title: "Routing setup", description: "Configure departments, report categories, and service areas.", action: "Manage routing" },
    ]
      : wardAdmin
        ? [{ href: "/ward", title: "Ward progress", description: "See cases, assigned staff, time open, and overdue work in your wards.", action: "Open ward dashboard" }]
        : staff
      ? [{ href: "/officer/cases", title: "Staff case queue", description: "Review cases routed to your department and update their progress.", action: "Open case queue" }]
      : role === "citizen"
        ? [
          { href: "/report", title: "Report an issue", description: "Send a description, photo, and location to your local service team.", action: "Start a report" },
          { href: "/my-reports", title: "Track my reports", description: "See case status, department updates, and next steps.", action: "View my reports" },
        ]
        : [
          { href: "/login", title: "Sign in or create an account", description: "Verify your phone to continue. New citizens are registered automatically.", action: "Continue with phone" },
          { href: "/report", title: "How reporting works", description: "Prepare a civic issue report with a photo and location.", action: "View report form" },
        ];

  return (
    <main className="home-shell">
      <nav className="topbar home-topbar">
        <a className="brand" href="/">Effi<span> civic services</span></a>
        {ready && (role ? <div className="nav-actions"><span className="role-pill">{role}</span><button className="button-secondary compact" onClick={() => void handleSignOut()}>Sign out</button></div> : <a className="text-link" href="/login">Sign in</a>)}
      </nav>
      <section className="home-hero">
        <div className="home-copy">
          <p className="eyebrow">Civic issue reporting</p>
          <h1>{role ? `Welcome${name ? `, ${name}` : ""}.` : "Local issues deserve clear follow-through."}</h1>
          <p className="intro">Effi brings reports, departments, and progress updates together so people can see what happens after an issue is reported.</p>
          {role && <p className="home-role-note">You’re signed in to the <strong>{role}</strong> workspace. Choose what you’d like to do.</p>}
        </div>
        <div className="home-visual" role="img" aria-label="A busy Pune neighborhood street"><div className="home-visual-caption"><span className="visual-kicker">COMMUNITY IN ACTION</span><strong>From report<br/>to resolution.</strong><span>Every local issue deserves a clear next step.</span></div><div className="visual-orbit" aria-hidden="true"><span>01</span><i>Report<br/>tracked</i></div><a className="photo-credit" href="https://unsplash.com/photos/LLmNU3lm6HM" target="_blank" rel="noreferrer">Pune street · Photo by Prayag Tejwani / Unsplash</a></div>
      </section>
      <section className="home-portal" aria-label={role ? `${role} options` : "Get started"}>
        <div className="home-section-heading"><div><p className="eyebrow">{role ? "Your workspace" : "Get started"}</p><h2>{role === "admin" ? "Administration" : wardAdmin ? "Ward operations" : staff ? "Department operations" : role === "citizen" ? "Your civic portal" : "Choose your next step"}</h2></div></div>
        <div className="home-card-grid">{links.map((link) => <article className="panel home-card" key={link.href}><div><h3>{link.title}</h3><p className="muted">{link.description}</p></div><a className="button-link" href={link.href}>{link.action}<span aria-hidden="true"> →</span></a></article>)}</div>
      </section>
      <section className="home-flow" aria-label="How Effi works">
        <div className="home-section-heading"><div><p className="eyebrow">A CLEARER CIVIC LOOP</p><h2>One report. Clear next steps.</h2><p className="muted">From the first photo to the final update, everyone can see what happens next.</p></div></div>
        <div className="flow-grid">
          <article className="flow-card"><span className="flow-number">01</span><div><h3>Report what you see</h3><p className="muted">Add a photo, describe the issue, and pin the location in your ward.</p></div><span className="flow-icon" aria-hidden="true">↗</span></article>
          <article className="flow-card"><span className="flow-number">02</span><div><h3>Reach the right team</h3><p className="muted">Reports go to the configured department and local service area.</p></div><span className="flow-icon" aria-hidden="true">⌖</span></article>
          <article className="flow-card"><span className="flow-number">03</span><div><h3>Follow the progress</h3><p className="muted">Citizens and officers can follow ownership, status, and resolution evidence.</p></div><span className="flow-icon" aria-hidden="true">✓</span></article>
        </div>
      </section>
      <section className="home-bottom-cta"><div><p className="eyebrow">SMALL ACTIONS. STRONGER NEIGHBORHOODS.</p><h2>Help your city move forward.</h2><p>Start with one issue. Effi will help keep the follow-through visible.</p></div><a className="button-link" href={role === "citizen" ? "/report" : role ? links[0]?.href ?? "/" : "/login"}>{role === "citizen" ? "Report an issue" : role ? "Open your workspace" : "Get started"}<span aria-hidden="true"> →</span></a></section>
      {!role && <p className="home-footnote">One-time phone verification works for both sign-in and first-time account creation.</p>}
    </main>
  );
}
