import type { NextFunction, Request, Response } from "express";

type Window = { start: number; count: number };

export function createIpRateLimit(input: { limit: number; windowMs: number }) {
  const windows = new Map<string, Window>();
  return (request: Request, response: Response, next: NextFunction) => {
    const now = Date.now();
    const key = request.ip ?? request.socket.remoteAddress ?? "unknown";
    const existing = windows.get(key);
    const current = !existing || now - existing.start >= input.windowMs ? { start: now, count: 0 } : existing;
    current.count += 1;
    windows.set(key, current);
    if (windows.size > 10_000) {
      for (const [entryKey, entry] of windows) if (now - entry.start >= input.windowMs) windows.delete(entryKey);
    }
    if (current.count > input.limit) {
      response.setHeader("Retry-After", String(Math.max(1, Math.ceil((current.start + input.windowMs - now) / 1000))));
      response.status(429).json({ error: { code: "RATE_LIMITED", message: "Too many requests. Please wait and try again." } });
      return;
    }
    next();
  };
}

export class SenderRateLimit {
  private readonly windows = new Map<string, Window>();

  constructor(private readonly limit = 20, private readonly windowMs = 60_000) {}

  allow(sender: string, now = Date.now()) {
    const existing = this.windows.get(sender);
    const current = !existing || now - existing.start >= this.windowMs ? { start: now, count: 0 } : existing;
    current.count += 1;
    this.windows.set(sender, current);
    if (this.windows.size > 10_000) {
      for (const [key, value] of this.windows) if (now - value.start >= this.windowMs) this.windows.delete(key);
    }
    return current.count <= this.limit;
  }
}
