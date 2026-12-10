import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Effi | Civic issue reporting",
  description: "Report and track local civic issues with Effi.",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}<footer className="site-footer"><a className="footer-brand" href="/">Effi</a><span>People · Progress · Safer communities</span><nav aria-label="Footer"><a href="/">Home</a><a href="/report">Report an issue</a><a href="/my-reports">Track a report</a></nav><small>© {new Date().getFullYear()} Effi Civic Services</small></footer></body>
    </html>
  );
}
