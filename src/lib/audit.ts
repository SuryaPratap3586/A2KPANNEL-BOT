import type { Prisma } from "@prisma/client";

/** Module of an audit action (for the filter), from the start of its name. */
export const MODULES: Record<string, string[]> = {
  Videos: ["VIDEO", "VIEWS"],
  Payments: ["PAYMENT", "ADJUST", "AGENT_WEEKLY_PAYOUT"],
  Accounts: ["ACCOUNT"],
  Agents: ["AGENT"],
  Bloggers: ["BLOGGER"],
  Rates: ["RATE", "PLAN", "BONUS", "AGENT_BONUS"],
  Broadcast: ["BROADCAST"],
  Security: ["LOGIN", "ADMIN", "PASSWORD", "AUDIT"],
};
export function moduleOf(action: string): string {
  let best = "Other",
    len = 0;
  for (const [m, pre] of Object.entries(MODULES))
    for (const p of pre) if (action.startsWith(p) && p.length > len) (best = m), (len = p.length);
  return best;
}

/** Money and security records cannot be deleted by hand (and are kept 90 days instead of 3 by the cron):
 *  payments, adjustments, payouts, rates / plans / bonuses, manual payable views, deleted videos, logins, admin changes, log deletions. */
export const PROTECTED_PREFIXES = [
  "PAYMENT_",
  "ADJUST_",
  "AGENT_WEEKLY_PAYOUT",
  "RATE_SET",
  "PLAN_",
  "AGENT_BONUS",
  "BONUS_RULE",
  "VIEWS_MANUAL",
  "VIEWS_USE_LIVE",
  "VIDEOS_DELETED",
  "VIDEO_DELETED",
  "LOGIN_",
  "ADMIN_",
  "PASSWORD_CHANGED",
  "AUDIT_DELETED",
];
export const isProtected = (action: string) => PROTECTED_PREFIXES.some((p) => action.startsWith(p));
/** Prisma filter: logs that may be deleted. */
export const deletableWhere: Prisma.AuditLogWhereInput = {
  NOT: PROTECTED_PREFIXES.map((p) => ({ action: { startsWith: p } })),
};
export const protectedWhere: Prisma.AuditLogWhereInput = {
  OR: PROTECTED_PREFIXES.map((p) => ({ action: { startsWith: p } })),
};

export type AuditFilter = { from?: string; to?: string; actor?: string; action?: string; module?: string };
const day = /^\d{4}-\d{2}-\d{2}$/;
/** Filter of the Audit Logs page (dates are IST calendar days, inclusive). */
export function auditWhere(f: AuditFilter): Prisma.AuditLogWhereInput {
  const and: Prisma.AuditLogWhereInput[] = [];
  const ist = (d: string, end: boolean) => new Date(new Date(d + "T00:00:00+05:30").getTime() + (end ? 86_400_000 : 0));
  if (f.from && day.test(f.from)) and.push({ createdAt: { gte: ist(f.from, false) } });
  if (f.to && day.test(f.to)) and.push({ createdAt: { lt: ist(f.to, true) } });
  if (f.actor) and.push({ actor: f.actor });
  if (f.action) and.push({ action: f.action });
  if (f.module && MODULES[f.module]) and.push({ OR: MODULES[f.module].map((p) => ({ action: { startsWith: p } })) });
  return and.length ? { AND: and } : {};
}
