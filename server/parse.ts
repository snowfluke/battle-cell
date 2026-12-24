import type { ClientMsg } from "../shared/protocol.ts";
import { GERMS, MODES, SLOTS, type Germ, type Mode } from "../shared/rules.ts";

const isMode = (v: unknown): v is Mode => typeof v === "string" && Object.hasOwn(MODES, v);
const isGerm = (v: unknown): v is Germ => (GERMS as readonly unknown[]).includes(v);
const isCoord = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 200;

export function cleanName(v: unknown): string {
  // Control and direction-changing characters could break the kill feed for everyone else.
  const name = typeof v === "string" ? v.replace(/[\p{C}\p{Z}]+/gu, " ").trim().slice(0, 16) : "";
  return name || "Patient Zero";
}

/** Null for anything that is not a well-formed client message. */
export function parseClientMsg(raw: string): ClientMsg | null {
  let m: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    m = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  switch (m.t) {
    case "join": {
      if (!isGerm(m.germ) || !isMode(m.mode)) return null;
      const code = typeof m.code === "string" && /^[A-Z]{4}$/.test(m.code.toUpperCase()) ? m.code.toUpperCase() : null;
      if (m.code !== null && code === null) return null;
      const key = typeof m.key === "string" && m.key.length <= 64 ? m.key : null;
      const tint = typeof m.tint === "number" && Number.isInteger(m.tint) && m.tint >= 0 && m.tint < 6 ? m.tint : 0;
      return { t: "join", name: cleanName(m.name), germ: m.germ, tint, code, mode: m.mode, private: m.private === true, key };
    }
    case "team":
      return typeof m.team === "number" && Number.isInteger(m.team) && m.team >= 0 && m.team < SLOTS ? { t: "team", team: m.team } : null;
    case "start":
      return { t: "start" };
    case "setup":
      return isMode(m.mode) ? { t: "setup", mode: m.mode } : null;
    case "ping":
      return isCoord(m.x) && isCoord(m.z) ? { t: "ping", x: m.x, z: m.z } : null;
    case "sync":
      return typeof m.at === "number" && Number.isFinite(m.at) ? { t: "sync", at: m.at } : null;
    default:
      return null;
  }
}
