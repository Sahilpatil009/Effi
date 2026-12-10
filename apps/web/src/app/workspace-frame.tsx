"use client";

import { useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { readSession } from "../lib/api";

type LinkItem = { label: string; href: string; icon: string };
const linksByRole: Record<string, LinkItem[]> = {
  admin: [
    { label: "Overview", href: "/admin", icon: "▦" },
    { label: "Routing setup", href: "/admin/routing", icon: "⌖" },
    { label: "Case operations", href: "/officer/cases", icon: "▤" },
  ],
  officer: [{ label: "Cases", href: "/officer/cases", icon: "▤" }],
  supervisor: [{ label: "Cases", href: "/officer/cases", icon: "▤" }],
  ward_admin: [{ label: "Ward progress", href: "/ward", icon: "⌖" }],
  worker: [{ label: "My assigned work", href: "/worker", icon: "♧" }],
};

export function WorkspaceFrame({ children, role, subtitle }: { children: ReactNode; role: string; subtitle: string }) {
  const pathname = usePathname();
  const [displayName, setDisplayName] = useState("");
  const roleKey = role.toLowerCase();
  const links = linksByRole[roleKey] ?? [];
  useEffect(() => { setDisplayName(readSession()?.user.name?.trim() ?? ""); }, []);

  return <main className="workspace-shell">
    <aside className="workspace-sidebar">
      <a className="workspace-brand" href="/" aria-label="Effi home"><strong>Effi</strong><span>People / Progress / Safer Communities</span></a>
      <nav className="workspace-nav" aria-label={`${role} navigation`}>
        {links.map((item) => <a key={item.href} href={item.href} className={`workspace-nav-link${pathname === item.href ? " active" : ""}`}><span className="workspace-nav-icon" aria-hidden="true">{item.icon}</span>{item.label}</a>)}
      </nav>
      <div className="workspace-sidebar-art"><img src="/civic-building-mark.png" alt="Civic building with the Indian tricolor" /></div>
      <a className="workspace-governance" href="/">Effi Civic Platform<br/>Community Governance</a>
    </aside>
    <div className="workspace-main">
      <header className="workspace-topbar"><div className="workspace-crumb">Effi <span>/</span> {subtitle}</div><a className="workspace-profile" href="/" aria-label="Open home workspace"><span className="workspace-avatar">{displayName ? displayName[0].toUpperCase() : "E"}</span><span><strong>{displayName || role.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase())}</strong><small>{role.replaceAll("_", " ")}</small></span></a></header>
      <div className="workspace-content">{children}</div>
    </div>
  </main>;
}
