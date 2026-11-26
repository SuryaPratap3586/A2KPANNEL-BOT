"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireStaff, requireSuper } from "@/lib/auth";
import { randomToken, sha256 } from "@/lib/security";
import {
  applyViews,
  fetchAll,
  recordStat,
  refreshVideo,
  resetToLive,
} from "@/lib/views";
import { getAgentBonus } from "@/lib/settings";
import { agentBalance } from "@/lib/balance";
import { creditEligible } from "@/lib/commission";
import { tgSend } from "@/lib/notify";
import { istDateTime, trackEnd } from "@/lib/week";
import { TARGETS, Target, createBroadcast } from "@/lib/broadcast";
import { isBloggerPlatform } from "@/lib/platforms";
import { purgeVideos } from "@/lib/videoDelete";
import { isArchiveFilter, tabWhere } from "@/lib/videoTabs";
import { AuditFilter, auditWhere, deletableWhere } from "@/lib/audit";
import type { Prisma } from "@prisma/client";

const id = z.string().cuid();
const pw = z
  .string()
  .min(12, "Password must be at least 12 characters")
  .max(100);
const log = (actor: string, action: string, detail?: string) =>
  db.auditLog.create({ data: { actor, action, detail } });
const back = (path: string, msg: string): never =>
  redirect(
    `${path}${path.includes("?") ? "&" : "?"}msg=${encodeURIComponent(msg)}`,
  );

/* ───────────── STAFF (admin + super admin): video moderation only ───────────── */

export async function reviewVideo(fd: FormData) {
  const me = await requireStaff();
  const vid = id.parse(fd.get("id"));
  const decision = z.enum(["APPROVED", "REJECTED"]).parse(fd.get("decision"));
  const reason =
    decision === "REJECTED"
      ? z.string().trim().min(2, "A rejection reason is required.").max(200).parse(fd.get("reason"))
      : null;
  const tab = String(fd.get("tab") ?? "PENDING");
  const now = new Date(); // approval timestamp = start of this video's own 168-hour tracking window
  // Pending videos can be approved or rejected. An approved video (Tracking / Completed) can still be rejected,
  // but only while it has no earnings, so a rejection never takes money away from a balance.
  const u =
    decision === "APPROVED"
      ? await db.video.updateMany({
          where: { id: vid, status: "PENDING" },
          data: { status: "APPROVED", rejectReason: null, reviewedById: me.id, reviewedAt: now, trackEndsAt: trackEnd(now) },
        })
      : await db.video.updateMany({
          where: { id: vid, OR: [{ status: "PENDING" }, { status: "APPROVED", earnings: 0 }] },
          data: {
            status: "REJECTED",
            rejectReason: reason,
            rejectedAt: now,
            rejectedBy: me.email,
            frozen: true,
            ...(tab === "PENDING" ? { reviewedById: me.id, reviewedAt: now } : {}), // keeps the approval time of an approved video
          },
        });
  if (u.count !== 1) {
    const cur = await db.video.findUnique({ where: { id: vid }, select: { status: true, earnings: true } });
    back(
      `/admin/videos?status=${tab}`,
      cur?.status === "APPROVED" && Number(cur.earnings) !== 0
        ? "This video already has earnings. Set its payable views to 0 first (the payment is then removed), then reject it."
        : "This video was already reviewed by someone else.",
    );
  }
  const v = await db.video.findUniqueOrThrow({
    where: { id: vid },
    include: { blogger: true },
  });
  await log(me.email, "VIDEO_" + decision, decision === "REJECTED" ? `${vid} reason="${reason}"` : vid);
  // INITIAL views (baseline of the 168 hours) are fetched now and saved before the page answers (at most 15 s;
  // if the platform is slow or fails, the hourly cron retries during the first 6 hours, or the admin types them).
  if (decision === "APPROVED")
    await Promise.race([
      refreshVideo(vid, "AUTO").catch(() => {}),
      new Promise((r) => setTimeout(r, 15_000)),
    ]);
  // Telegram message and agent bonus check run in the background so the button answers at once
  void tgSend(
    process.env.BLOGGER_BOT_TOKEN,
    v.blogger.telegramId,
    decision === "APPROVED"
      ? `✅ Your video was approved:\n${v.url}\nViews are tracked for 7 days (168 hours) from now.`
      : `❌ Your video was rejected.\nReason: ${reason}\n${v.url}`,
  );
  if (decision === "APPROVED")
    creditEligible({ bloggerId: v.bloggerId }).catch(() => {});
  revalidatePath("/admin/videos");
}

/** Super admin permanently deletes videos (one, the ticked ones, or all of the current tab + filter).
 *  Money is never lost: purgeVideos keeps each video's earnings in VideoLedger in the same transaction,
 *  so balances, payments, withdrawals and agent bonuses stay exactly as they were. Pending videos cannot be bulk deleted. */
export async function deleteVideos(fd: FormData) {
  const me = await requireSuper();
  const tab = z.enum(["TRACKING", "COMPLETED", "ARCHIVE", "REJECTED"]).parse(fd.get("tab"));
  const f = String(fd.get("f") ?? "");
  const filter = isArchiveFilter(f) && tab === "ARCHIVE" ? f : undefined;
  const ret = `/admin/videos?status=${tab}${filter ? "&f=" + filter : ""}`;
  if (fd.get("confirm") !== "DELETE") back(ret, 'Nothing deleted: type DELETE to confirm.');
  const mode = z.enum(["one", "selected", "all"]).parse(fd.get("mode"));
  const where = tabWhere(tab, new Date(), filter);
  let ids: string[];
  if (mode === "all") {
    // everything this tab shows (plus, in the Archive, videos hidden by the old "delete" which only hid them)
    const rows = await db.video.findMany({
      where: tab === "ARCHIVE" && !filter ? { OR: [where, { deletedAt: { not: null } }] } : where,
      select: { id: true },
      take: 5000,
    });
    ids = rows.map((r) => r.id);
  } else {
    const asked = z.array(id).max(5000).parse(fd.getAll("ids").map(String));
    // only ids that really belong to this tab can be deleted from it
    const rows = await db.video.findMany({ where: { AND: [where, { id: { in: asked } }] }, select: { id: true } });
    ids = rows.map((r) => r.id);
  }
  if (!ids.length) back(ret, "Nothing to delete: no video was selected.");
  const n = await purgeVideos(ids, me.email);
  back(ret, `${n} video(s) permanently deleted. Earnings, payments and balances are unchanged.`);
}

export async function setViews(fd: FormData) {
  // manual PAYABLE views (+ optional likes / comments): the only source of the blogger's payment, allowed after the 168 hours
  const me = await requireStaff();
  const vid = id.parse(fd.get("id"));
  const cur = await db.video.findUnique({ where: { id: vid }, select: { status: true, trackEndsAt: true } });
  if (!cur || cur.status !== "APPROVED") back("/admin/videos?status=COMPLETED", "This video is not approved.");
  if (cur!.trackEndsAt > new Date())
    back("/admin/videos?status=TRACKING", `Payable views can be entered after the 168 hours are complete (${istDateTime(cur!.trackEndsAt)} IST).`);
  const count = z.coerce.number().int().min(0).max(2_000_000_000);
  const views = count.parse(fd.get("views"));
  const opt = (k: string) => {
    const raw = fd.get(k);
    return raw === null || raw === "" ? undefined : count.parse(raw);
  };
  const likes = opt("likes"),
    comments = opt("comments");
  await applyViews(vid, views, "MANUAL", me.id);
  const v = await db.video.findUnique({ where: { id: vid } });
  if (v && v.status === "APPROVED") {
    // Platforms without API data (never fetched): the typed numbers are also the live numbers
    await db.video.update({
      where: { id: vid },
      data: {
        ...(likes !== undefined ? { likes } : {}),
        ...(comments !== undefined ? { comments } : {}),
        ...(!v.lastFetchedAt
          ? {
              liveViews: views,
              ...(v.baseViews === null
                ? { baseViews: 0, baseAt: new Date() }
                : {}),
            }
          : {}),
      },
    });
  }
  await recordStat(vid);
  await log(
    me.email,
    "VIEWS_MANUAL",
    `${vid}=${views}${likes !== undefined ? " likes=" + likes : ""}${comments !== undefined ? " comments=" + comments : ""}`,
  );
  revalidatePath("/admin/videos");
}

/** Admin types the INITIAL and / or 7-DAY views when fetching failed (or to correct them). These are actual views only:
 *  they never create a payment (payable views are entered separately). 7-day views only after the 168 hours; then fetching stops. */
export async function setActualViews(fd: FormData) {
  const me = await requireStaff();
  const vid = id.parse(fd.get("id"));
  const count = z.coerce.number().int().min(0).max(2_000_000_000);
  const opt = (k: string) => {
    const raw = fd.get(k);
    return raw === null || raw === "" ? undefined : count.parse(raw);
  };
  const initial = opt("initial"),
    final = opt("final");
  const back2 = (m: string) => back("/admin/videos?status=" + String(fd.get("tab") ?? "TRACKING"), m);
  if (initial === undefined && final === undefined) back2("Enter the initial views, the 7-day views, or both.");
  const v = await db.video.findUnique({ where: { id: vid } });
  if (!v || v.status !== "APPROVED") back2("This video is not approved.");
  const now = new Date();
  if (final !== undefined && v!.trackEndsAt > now)
    back2(`7-day views can be entered after the 168 hours are complete (${istDateTime(v!.trackEndsAt)} IST).`);
  await db.video.update({
    where: { id: vid },
    data: {
      ...(initial !== undefined ? { baseViews: initial, baseAt: now, baseManual: true } : {}),
      ...(final !== undefined ? { finalViews: final, finalAt: now, finalManual: true, frozen: true } : {}),
    },
  });
  await log(me.email, "VIEWS_ACTUAL_MANUAL", `${vid}${initial !== undefined ? " initial=" + initial : ""}${final !== undefined ? " 7day=" + final : ""}`);
  back2("Actual views saved." + (final !== undefined ? " Now check the difference and enter the payable views." : ""));
}

export async function resetToLiveAction(fd: FormData) {
  // admin chooses to pay on the fetched gained views (final - starting); only after the 168 hours
  const me = await requireStaff();
  const vid = id.parse(fd.get("id"));
  const cur = await db.video.findUnique({ where: { id: vid }, select: { trackEndsAt: true } });
  if (!cur || cur.trackEndsAt > new Date()) back("/admin/videos?status=TRACKING", "Payable views can be set only after the 168 hours are complete.");
  await resetToLive(vid, me.id);
  await log(me.email, "VIEWS_USE_LIVE", vid);
  revalidatePath("/admin/videos");
}

export async function fetchOneAction(fd: FormData) {
  // automatic fetch for one video
  const me = await requireStaff();
  const r = await refreshVideo(id.parse(fd.get("id")), "FETCH", me.id);
  await log(me.email, "VIEWS_FETCH_ONE", r);
  back(
    `/admin/videos?status=${r === "final" || r === "nobase" || r === "closed" ? "COMPLETED" : "TRACKING"}`,
    {
      ok: "Actual views fetched (information only, no payment).",
      final:
        "Final actual views fetched and tracking closed. Now enter the payable views on the Completed tab.",
      nobase:
        "Final views fetched, but the starting views were never fetched, so the gain is unknown. Enter the views manually.",
      closed:
        "Tracking is closed for this video (final views already saved). Correct the views manually if needed.",
      nodata:
        "Fetching failed: the reason is shown under the video (Fetch status). You can enter the views manually.",
      notapproved: "This video is not approved.",
    }[r],
  );
}

export async function fetchAllAction() {
  // the due fetches: missing starting views + final views of videos whose 168 hours are over
  const me = await requireStaff();
  const r = await fetchAll(me.id, 45_000);
  await log(me.email, "VIEWS_FETCH_ALL", `${r.updated}/${r.tried}`);
  back(
    "/admin/videos?status=TRACKING",
    r.tried
      ? `Fetched ${r.updated} of ${r.tried} due videos.${r.remaining ? ` ${r.remaining} more are left, press again.` : ""} Videos without auto data need manual views.`
      : "Nothing is due: no video needs its starting or final views right now.",
  );
}

export async function changeOwnPassword(fd: FormData) {
  const me = await requireStaff();
  const cur = z.string().max(100).parse(fd.get("current"));
  const next = pw.safeParse(fd.get("next"));
  if (!next.success) back("/admin/account", next.error.issues[0].message);
  const a = await db.admin.findUniqueOrThrow({ where: { id: me.id } });
  if (!(await bcrypt.compare(cur, a.passwordHash)))
    back("/admin/account", "Current password is wrong.");
  await db.admin.update({
    where: { id: me.id },
    data: { passwordHash: await bcrypt.hash(String(fd.get("next")), 12) },
  });
  await log(me.email, "PASSWORD_CHANGED");
  back("/admin/account", "Password changed.");
}

/* ───────────── SUPER ADMIN ONLY ───────────── */

// Team management
export async function createAdmin(fd: FormData) {
  const me = await requireSuper();
  const name = z.string().trim().min(2).max(60).parse(fd.get("name"));
  const email = z
    .string()
    .email()
    .max(120)
    .parse(fd.get("email"))
    .toLowerCase();
  const password = pw.safeParse(fd.get("password"));
  if (!password.success) back("/admin/team", password.error.issues[0].message);
  if (await db.admin.findUnique({ where: { email } }))
    back("/admin/team", "That email already exists.");
  await db.admin.create({
    data: {
      name,
      email,
      role: "ADMIN",
      passwordHash: await bcrypt.hash(String(fd.get("password")), 12),
    },
  });
  await log(me.email, "ADMIN_CREATED", email);
  back("/admin/team", `Admin ${email} created.`);
}

async function otherActiveSupers(excludeId: string) {
  return db.admin.count({
    where: { role: "SUPER", active: true, id: { not: excludeId } },
  });
}

export async function setAdminRole(fd: FormData) {
  // give / take super admin access
  const me = await requireSuper();
  const target = id.parse(fd.get("id"));
  const role = z.enum(["SUPER", "ADMIN"]).parse(fd.get("role"));
  if (role === "ADMIN" && (await otherActiveSupers(target)) === 0)
    back(
      "/admin/team",
      "There must always be at least one active super admin.",
    );
  const t = await db.admin.update({ where: { id: target }, data: { role } });
  await log(me.email, "ADMIN_ROLE_" + role, t.email);
  back(
    "/admin/team",
    `${t.email} is now ${role === "SUPER" ? "Super admin" : "Admin"}.`,
  );
}

export async function setAdminActive(fd: FormData) {
  const me = await requireSuper();
  const target = id.parse(fd.get("id"));
  const active = fd.get("active") === "true";
  if (!active && (await otherActiveSupers(target)) === 0) {
    const t = await db.admin.findUnique({ where: { id: target } });
    if (t?.role === "SUPER")
      back(
        "/admin/team",
        "There must always be at least one active super admin.",
      );
  }
  const t = await db.admin.update({ where: { id: target }, data: { active } });
  await log(
    me.email,
    active ? "ADMIN_ACTIVATED" : "ADMIN_DEACTIVATED",
    t.email,
  );
  back("/admin/team", `${t.email} ${active ? "activated" : "deactivated"}.`);
}

export async function resetAdminPassword(fd: FormData) {
  const me = await requireSuper();
  const target = id.parse(fd.get("id"));
  const password = pw.safeParse(fd.get("password"));
  if (!password.success) back("/admin/team", password.error.issues[0].message);
  const t = await db.admin.update({
    where: { id: target },
    data: { passwordHash: await bcrypt.hash(String(fd.get("password")), 12) },
  });
  await log(me.email, "ADMIN_PASSWORD_RESET", t.email);
  back("/admin/team", `Password reset for ${t.email}.`);
}

// Agents, bloggers, accounts
type CreateAgentState = {
  token: string | null;
  error?: string;
  linked?: boolean;
  plan?: string;
};

// Telegram ID is optional. With an ID the agent only needs /start in the agent bot; the token still works too.
export async function createAgent(
  _prev: CreateAgentState,
  fd: FormData,
): Promise<CreateAgentState> {
  const me = await requireSuper();
  const name = z.string().trim().min(2).max(60).parse(fd.get("name"));
  const rawId = String(fd.get("telegramId") ?? "").trim();
  if (rawId && !/^\d{5,15}$/.test(rawId))
    return {
      token: null,
      error: "Telegram ID must be a number (5 to 15 digits).",
    };
  if (
    rawId &&
    (await db.agent.findUnique({ where: { telegramId: BigInt(rawId) } }))
  )
    return {
      token: null,
      error: "Another agent already uses this Telegram ID.",
    };
  const planId = String(fd.get("planId") ?? "");
  const plan = planId
    ? await db.plan.findUnique({ where: { id: planId } })
    : null;
  if (planId && !plan) return { token: null, error: "Plan not found." };
  const token = "AGT-" + randomToken(18); // shown ONCE, only hash stored
  const a = await db.agent.create({
    data: {
      name,
      tokenHash: sha256(token),
      telegramId: rawId ? BigInt(rawId) : null,
      planId: plan?.id,
    },
  });
  await log(me.email, "AGENT_CREATED", `${a.id}${rawId ? " tg=" + rawId : ""}`);
  revalidatePath("/admin/agents");
  return {
    token,
    linked: !!rawId,
    plan: plan
      ? `${plan.code}: agent Rs ${plan.agentBonus} per blogger, blogger Rs ${plan.bloggerPerMillion} per million views`
      : undefined,
  };
}

export async function setAgentTelegramId(fd: FormData) {
  // set, change or clear (empty) an agent's Telegram ID
  const me = await requireSuper();
  const agentId = id.parse(fd.get("id"));
  const rawId = String(fd.get("telegramId") ?? "").trim();
  if (rawId && !/^\d{5,15}$/.test(rawId))
    back("/admin/agents", "Telegram ID must be a number (5 to 15 digits).");
  if (rawId) {
    const other = await db.agent.findUnique({
      where: { telegramId: BigInt(rawId) },
    });
    if (other && other.id !== agentId)
      back("/admin/agents", "Another agent already uses this Telegram ID.");
  }
  await db.agent.update({
    where: { id: agentId },
    data: { telegramId: rawId ? BigInt(rawId) : null },
  });
  await log(
    me.email,
    "AGENT_TELEGRAM_ID",
    `${agentId} -> ${rawId || "cleared"}`,
  );
  back(
    "/admin/agents",
    rawId
      ? "Telegram ID saved."
      : "Telegram ID cleared. Agent must log in with token again.",
  );
}

export async function setAgentStatus(fd: FormData) {
  const me = await requireSuper();
  const agentId = id.parse(fd.get("id"));
  const status = z
    .enum(["ACTIVE", "SUSPENDED", "DELETED"])
    .parse(fd.get("status"));
  await db.agent.update({ where: { id: agentId }, data: { status } });
  await log(me.email, "AGENT_" + status, agentId);
  revalidatePath("/admin/agents");
}

export async function setBloggerStatus(fd: FormData) {
  const me = await requireSuper();
  const bid = id.parse(fd.get("id"));
  const status = z
    .enum(["ACTIVE", "SUSPENDED", "DELETED"])
    .parse(fd.get("status"));
  await db.blogger.update({ where: { id: bid }, data: { status } });
  await log(me.email, "BLOGGER_" + status, bid);
  revalidatePath("/admin/bloggers");
}

export async function reviewAccount(fd: FormData) {
  const me = await requireSuper();
  const aid = id.parse(fd.get("id"));
  const status = z.enum(["APPROVED", "REJECTED"]).parse(fd.get("decision"));
  const reason =
    status === "REJECTED"
      ? z.string().trim().min(2).max(200).parse(fd.get("reason"))
      : null; // rejecting needs a reason, the blogger sees it
  if (status === "APPROVED") {
    // only Instagram, YouTube, Facebook and Moj accounts can be verified (old requests of other platforms can only be rejected)
    const cur = await db.socialAccount.findUnique({ where: { id: aid }, select: { platform: true } });
    if (!cur || !isBloggerPlatform(cur.platform))
      back("/admin/accounts", "Only Instagram, YouTube, Facebook and Moj accounts can be approved.");
  }
  const acc = await db.socialAccount.update({
    where: { id: aid },
    data: { status, rejectReason: reason },
    include: { blogger: true },
  });
  await log(me.email, "ACCOUNT_" + status, aid);
  if (status === "APPROVED") await creditEligible({ bloggerId: acc.bloggerId });
  void tgSend(
    process.env.BLOGGER_BOT_TOKEN,
    acc.blogger.telegramId,
    status === "APPROVED"
      ? `✅ Your ${acc.platform} account was approved:\n${acc.url}`
      : `❌ Your ${acc.platform} account was rejected (${reason}):\n${acc.url}`,
  );
  revalidatePath("/admin/accounts");
}

// Money
export async function setPayment(fd: FormData) {
  const me = await requireSuper();
  const wid = id.parse(fd.get("id"));
  const status = z
    .enum(["PENDING", "PROCESSING", "PAID", "REJECTED"])
    .parse(fd.get("status"));
  const note =
    status === "REJECTED"
      ? z.string().trim().min(2).max(200).parse(fd.get("note"))
      : null;
  // Allowed moves only. Complete and Rejected are final: bringing a rejected payment back would take the money again without a balance check.
  const FROM: Record<typeof status, ("PENDING" | "PROCESSING")[]> = {
    PENDING: ["PROCESSING"],
    PROCESSING: ["PENDING"],
    PAID: ["PENDING", "PROCESSING"],
    REJECTED: ["PENDING", "PROCESSING"],
  };
  const u = await db.withdrawal.updateMany({
    where: { id: wid, status: { in: FROM[status] } },
    data: { status, note },
  });
  if (u.count !== 1) return revalidatePath("/admin/payments"); // already final, or changed by someone else at the same time
  const w = await db.withdrawal.findUniqueOrThrow({
    where: { id: wid },
    include: { blogger: true, agent: true },
  });
  await log(me.email, "PAYMENT_" + status, wid);
  const to = w.blogger ?? w.agent; // rejected payments return the money to the balance automatically
  const label = {
    PENDING: "Pending",
    PROCESSING: "In progress",
    PAID: "Complete",
    REJECTED: "Rejected",
  }[status];
  if (to?.telegramId)
    void tgSend(
      w.blogger ? process.env.BLOGGER_BOT_TOKEN : process.env.AGENT_BOT_TOKEN,
      to.telegramId,
      `💸 Payment ₹${w.amount}: ${label}${note ? " (" + note + ")" : ""}`,
    );
  revalidatePath("/admin/payments");
}

export async function adjust(fd: FormData) {
  const me = await requireSuper();
  const kind = z.enum(["agent", "blogger"]).parse(fd.get("kind"));
  const target = id.parse(fd.get("id"));
  const amount = z.coerce
    .number()
    .min(-10_000_000)
    .max(10_000_000)
    .refine((n) => n !== 0, "zero")
    .parse(fd.get("amount"));
  const reason = z.string().trim().min(2).max(120).parse(fd.get("reason"));
  await db.adjustment.create({
    data: {
      amount,
      reason,
      ...(kind === "agent" ? { agentId: target } : { bloggerId: target }),
    },
  });
  await log(
    me.email,
    "ADJUST_" + kind.toUpperCase(),
    `${target} ${amount} ${reason}`,
  );
  revalidatePath("/admin/agents");
  revalidatePath("/admin/bloggers");
}

export async function assignAgent(fd: FormData) {
  const me = await requireSuper();
  const bid = id.parse(fd.get("id"));
  const raw = String(fd.get("agentId") ?? "");
  const agentId = raw ? id.parse(raw) : null;
  const ag = agentId
    ? await db.agent.findUnique({
        where: { id: agentId },
        include: { plan: true },
      })
    : null;
  const bonus = ag
    ? ag.plan
      ? Number(ag.plan.agentBonus)
      : await getAgentBonus()
    : 0; // bonus from the new agent's plan
  await db.blogger.update({
    where: { id: bid },
    data: { agentId, agentBonus: bonus },
  });
  await log(me.email, "BLOGGER_AGENT_SET", `${bid} -> ${agentId ?? "none"}`);
  if (agentId) await creditEligible({ bloggerId: bid });
  revalidatePath("/admin/bloggers");
}

export async function setBloggerBonus(fd: FormData) {
  const me = await requireSuper();
  const bid = id.parse(fd.get("id"));
  const bonus = z.coerce.number().min(0).max(100000).parse(fd.get("bonus"));
  await db.blogger.update({ where: { id: bid }, data: { agentBonus: bonus } });
  await log(me.email, "AGENT_BONUS_EDIT", `${bid}=${bonus}`);
  revalidatePath("/admin/bloggers");
}

export async function setRate(fd: FormData) {
  const me = await requireSuper();
  const platform = z
    .enum([
      "INSTAGRAM",
      "YOUTUBE",
      "FACEBOOK",
      "SHARECHAT",
      "MOJ",
      "TIKTOK",
      "OTHER",
    ])
    .parse(fd.get("platform"));
  const perMillion = z.coerce
    .number()
    .min(0)
    .max(10_000_000)
    .parse(fd.get("rate"));
  await db.rate.upsert({
    where: { platform },
    update: { perMillion },
    create: { platform, perMillion },
  });
  await log(me.email, "RATE_SET", `${platform}=${perMillion}/million`);
  revalidatePath("/admin/rates");
}

export async function setAgentBonusDefault(fd: FormData) {
  const me = await requireSuper();
  const v = z.coerce.number().min(0).max(100000).parse(fd.get("bonus"));
  await db.setting.upsert({
    where: { key: "AGENT_PER_BLOGGER" },
    update: { value: String(v) },
    create: { key: "AGENT_PER_BLOGGER", value: String(v) },
  });
  await log(me.email, "AGENT_BONUS_DEFAULT", String(v)); // applies to bloggers who join from now on
  revalidatePath("/admin/rates");
}

// Pricing plans (D / S): the plan of an agent decides the agent bonus per blogger and the blogger rate per million views
export async function setAgentPlan(fd: FormData) {
  const me = await requireSuper();
  const agentId = id.parse(fd.get("id"));
  const raw = String(fd.get("planId") ?? "");
  const planId = raw ? id.parse(raw) : null;
  await db.agent.update({ where: { id: agentId }, data: { planId } });
  await log(me.email, "AGENT_PLAN_SET", `${agentId} -> ${planId ?? "none"}`); // applies to new bloggers and new views; old earnings stay as they are
  revalidatePath("/admin/agents");
  revalidatePath("/admin/bloggers");
}

export async function savePlan(fd: FormData) {
  const me = await requireSuper();
  const pid = id.parse(fd.get("id"));
  const name = z.string().trim().min(1).max(40).parse(fd.get("name"));
  const agentBonus = z.coerce
    .number()
    .min(0)
    .max(100000)
    .parse(fd.get("agentBonus"));
  const bloggerPerMillion = z.coerce
    .number()
    .min(0)
    .max(10_000_000)
    .parse(fd.get("bloggerPerMillion"));
  await db.plan.update({
    where: { id: pid },
    data: { name, agentBonus, bloggerPerMillion },
  });
  await log(
    me.email,
    "PLAN_EDIT",
    `${pid} bonus=${agentBonus} rate=${bloggerPerMillion}`,
  );
  revalidatePath("/admin/rates");
  revalidatePath("/admin/agents");
}

export async function createPlan(fd: FormData) {
  const me = await requireSuper();
  const code = z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{1,3}$/, "Mark must be 1 to 3 letters or numbers")
    .safeParse(fd.get("code"));
  if (!code.success) back("/admin/rates", code.error.issues[0].message);
  const name = z.string().trim().min(1).max(40).parse(fd.get("name"));
  const agentBonus = z.coerce
    .number()
    .min(0)
    .max(100000)
    .parse(fd.get("agentBonus"));
  const bloggerPerMillion = z.coerce
    .number()
    .min(0)
    .max(10_000_000)
    .parse(fd.get("bloggerPerMillion"));
  if (await db.plan.findUnique({ where: { code: code.data! } }))
    back("/admin/rates", "A plan with this mark already exists.");
  await db.plan.create({
    data: { code: code.data!, name, agentBonus, bloggerPerMillion },
  });
  await log(me.email, "PLAN_CREATED", code.data!);
  back("/admin/rates", "Plan created.");
}

// Rule: the agent bonus is credited when the blogger has an approved account and at least N approved videos
export async function setBonusRule(fd: FormData) {
  const me = await requireSuper();
  const n = z.coerce.number().int().min(1).max(100).parse(fd.get("minVideos"));
  await db.setting.upsert({
    where: { key: "AGENT_BONUS_MIN_VIDEOS" },
    update: { value: String(n) },
    create: { key: "AGENT_BONUS_MIN_VIDEOS", value: String(n) },
  });
  const credited = await creditEligible();
  await log(me.email, "BONUS_RULE", `min approved videos = ${n}`);
  back("/admin/rates", `Saved. ${credited} blogger(s) newly credited.`);
}

// Weekly (Monday) agent payment: creates ONE payment for everything that is due to the agent. Mark it Complete on the Payments page after you pay.
export async function createAgentPayout(fd: FormData) {
  const me = await requireSuper();
  const agentId = id.parse(fd.get("id"));
  const a = await db.agent.findUnique({ where: { id: agentId } });
  if (!a) back("/admin/agent-weekly", "Agent not found.");
  if (!a!.bankDetails)
    back(
      "/admin/agent-weekly",
      "This agent has not saved payment details yet.",
    );
  await creditEligible({ agentId });
  // Serializable: a double click (or two admins) cannot create two payments for the same money
  let due = 0;
  try {
    due = await db.$transaction(
      async (tx) => {
        const bal = Math.round((await agentBalance(agentId, tx)) * 100) / 100;
        if (bal <= 0) return 0;
        await tx.withdrawal.create({
          data: {
            agentId,
            amount: bal,
            details: a!.bankDetails!,
            status: "PROCESSING",
            note: "Weekly payment created by admin",
          },
        });
        return bal;
      },
      { isolationLevel: "Serializable" },
    );
  } catch {
    back(
      "/admin/agent-weekly",
      "Another payment for this agent was being created at the same moment. Refresh and check before trying again.",
    );
  }
  if (due <= 0) back("/admin/agent-weekly", "Nothing is due for this agent.");
  await log(me.email, "AGENT_WEEKLY_PAYOUT", `${agentId} ${due}`);
  if (a!.telegramId)
    void tgSend(
      process.env.AGENT_BOT_TOKEN,
      a!.telegramId,
      `💸 Your weekly payment of ₹${due} is being processed.`,
    );
  back(
    "/admin/agent-weekly",
    `Payment of ₹${due} created (In progress). Mark it Complete on the Payments page after you pay.`,
  );
}

// The link the blogger has to add in his social media account (bio / profile). Empty = remove.
export async function setBloggerLink(fd: FormData) {
  const me = await requireSuper();
  const bid = id.parse(fd.get("id"));
  const raw = String(fd.get("link") ?? "").trim();
  let link: string | null = null;
  if (raw) {
    try {
      const u = new URL(raw);
      if (u.protocol !== "https:" || raw.length > 500) throw new Error("bad");
      link = u.toString();
    } catch {
      back(
        "/admin/bloggers",
        "The link must start with https:// and be a valid link.",
      );
    }
  }
  const b = await db.blogger.update({
    where: { id: bid },
    data: { assignedLink: link },
  });
  await log(me.email, "BLOGGER_LINK_SET", `${bid} -> ${link ?? "removed"}`);
  if (link)
    void tgSend(
      process.env.BLOGGER_BOT_TOKEN,
      b.telegramId,
      `🔗 Add this link in your social media account:\n${link}`,
    );
  revalidatePath("/admin/bloggers");
}

// Broadcast (super admin only): the message is queued and the bots process sends it (rate limited, with retries)
export async function sendBroadcast(fd: FormData) {
  const me = await requireSuper();
  const message = z.string().trim().min(2, "Write a message first.").max(4000, "Telegram allows max 4000 characters.").safeParse(fd.get("message"));
  if (!message.success) back("/admin/broadcast", message.error.issues[0].message);
  const target = z.enum(Object.keys(TARGETS) as [Target, ...Target[]]).parse(fd.get("target"));
  const rawAgent = String(fd.get("agentId") ?? "");
  const agentId = target === "AGENT_BLOGGERS" ? id.parse(rawAgent) : null;
  const b = await createBroadcast(message.data!, target, agentId, me.email);
  await log(me.email, "BROADCAST", `${b.id} target=${target}${agentId ? ":" + agentId : ""} recipients=${b.total}`);
  back("/admin/broadcast", b.total ? `Broadcast queued for ${b.total} recipient(s). Delivery progress is shown below.` : "No recipients for this target. Nothing was sent.");
}

export async function cancelBroadcast(fd: FormData) {
  const me = await requireSuper();
  const bid = id.parse(fd.get("id"));
  await db.$transaction([
    db.broadcast.updateMany({ where: { id: bid, state: "SENDING" }, data: { state: "CANCELLED", finishedAt: new Date() } }),
    db.broadcastDelivery.updateMany({ where: { broadcastId: bid, status: "PENDING" }, data: { status: "FAILED", error: "cancelled by admin" } }),
  ]);
  await log(me.email, "BROADCAST_CANCEL", bid);
  back("/admin/broadcast", "Broadcast stopped. Messages already sent cannot be taken back.");
}

export async function retryBroadcast(fd: FormData) {
  // re-sends failed messages, except users who blocked the bot (403)
  const me = await requireSuper();
  const bid = id.parse(fd.get("id"));
  const r = await db.broadcastDelivery.updateMany({
    where: { broadcastId: bid, status: "FAILED", NOT: { error: { startsWith: "403" } } },
    data: { status: "PENDING", attempts: 0, nextTryAt: new Date(), error: null },
  });
  if (r.count) await db.broadcast.update({ where: { id: bid }, data: { state: "SENDING", finishedAt: null } });
  await log(me.email, "BROADCAST_RETRY", `${bid} ${r.count}`);
  back("/admin/broadcast", r.count ? `${r.count} failed message(s) queued again.` : "Nothing to retry (users who blocked the bot are not retried).");
}

/* ───────────── Audit logs (super admin) ───────────── */

/** Deletes one log, the ticked logs, or all logs of the current filter. Money and security logs are protected and are
 *  never deleted here. Only AuditLog rows are touched (no application data). The deletion itself is logged (protected). */
export async function deleteAuditLogs(fd: FormData) {
  const me = await requireSuper();
  const f: AuditFilter = {
    from: String(fd.get("from") ?? ""),
    to: String(fd.get("to") ?? ""),
    actor: String(fd.get("actor") ?? ""),
    action: String(fd.get("action") ?? ""),
    module: String(fd.get("module") ?? ""),
  };
  const ret = "/admin/audit?" + new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]).toString();
  if (fd.get("confirm") !== "DELETE") back(ret, "Nothing deleted: type DELETE to confirm.");
  const mode = z.enum(["one", "selected", "all"]).parse(fd.get("mode"));
  const where: Prisma.AuditLogWhereInput =
    mode === "all"
      ? { AND: [auditWhere(f), deletableWhere] }
      : { AND: [{ id: { in: z.array(id).max(5000).parse(fd.getAll("ids").map(String)) } }, deletableWhere] };
  const r = await db.auditLog.deleteMany({ where });
  if (r.count) await log(me.email, "AUDIT_DELETED", `${r.count} log(s) deleted (${mode})`);
  back(ret, r.count ? `${r.count} log(s) deleted. Protected money and security logs were kept.` : "Nothing deleted (protected logs cannot be deleted).");
}
