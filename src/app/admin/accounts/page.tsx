import type { Prisma, Review as ReviewState } from "@prisma/client";
import Link from "next/link";
import { db } from "@/lib/db";
import Btn from "@/app/admin/Btn";
import { pageSuper } from "@/lib/auth";
import { BLOGGER_PLATFORMS, accountName } from "@/lib/platforms";
import { istDateTime } from "@/lib/week";
import { reviewAccount } from "../actions";
import { RejectButton } from "../Confirm";
import PlanBadge from "../PlanBadge";
import Pager from "../Pager";
export const dynamic = "force-dynamic";

const PER_PAGE = 25;
const REASONS = [
  "Account is private",
  "Link is wrong",
  "Account is not yours",
  "Fake or inactive account",
  "Required link missing in bio",
];
const TABS: [string, string][] = [
  ["PENDING", "Pending"],
  ["APPROVED", "Approved"],
  ["REJECTED", "Rejected"],
  ["ALL", "All"],
];
const tone: Record<string, string> = {
  APPROVED: "bg-green-100 text-green-800",
  REJECTED: "bg-red-100 text-red-800",
  PENDING: "bg-amber-100 text-amber-800",
};

/** Approve / reject buttons of one account (reject asks for a reason the blogger sees). */
function Review({ id, status }: { id: string; status: string }) {
  return (
    <div className="flex flex-wrap gap-1">
      {status !== "APPROVED" && (
        <form action={reviewAccount}>
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="decision" value="APPROVED" />
          <Btn className="btn-g !px-2 !py-1 !text-xs">Approve</Btn>
        </form>
      )}
      {status !== "REJECTED" && (
        <RejectButton action={reviewAccount} hidden={{ id, decision: "REJECTED" }} reasons={REASONS} small />
      )}
    </div>
  );
}

export default async function Accounts({
  searchParams,
}: {
  searchParams: { status?: string; q?: string; platform?: string; page?: string; msg?: string };
}) {
  await pageSuper();
  const status = TABS.some(([k]) => k === searchParams.status) ? searchParams.status! : "PENDING";
  const platform = (BLOGGER_PLATFORMS as readonly string[]).includes(searchParams.platform ?? "") ? searchParams.platform! : "";
  const q = (searchParams.q ?? "").trim().slice(0, 60);
  const page = Math.max(1, parseInt(searchParams.page ?? "1", 10) || 1);
  const base: Prisma.SocialAccountWhereInput = {
    blogger: { status: { not: "DELETED" } },
    ...(platform ? { platform: platform as (typeof BLOGGER_PLATFORMS)[number] } : {}),
    ...(q
      ? {
          OR: [
            { url: { contains: q.replace(/^@/, ""), mode: "insensitive" } },
            { ref: { contains: q.replace(/^@/, "").toLowerCase() } },
            { blogger: { name: { contains: q, mode: "insensitive" } } },
            { blogger: { username: { contains: q.replace(/^@/, ""), mode: "insensitive" } } },
          ],
        }
      : {}),
  };
  const where: Prisma.SocialAccountWhereInput = status === "ALL" ? base : { ...base, status: status as ReviewState };
  const [list, total, counts] = await Promise.all([
    db.socialAccount.findMany({
      where,
      include: { blogger: { include: { agent: { include: { plan: true } } } } },
      orderBy: { createdAt: status === "PENDING" ? "asc" : "desc" },
      skip: (page - 1) * PER_PAGE,
      take: PER_PAGE,
    }),
    db.socialAccount.count({ where }),
    db.socialAccount.groupBy({ by: ["status"], where: base, _count: { _all: true } }),
  ]);
  // how many accounts each blogger on this page has (approved / pending / rejected)
  const per = list.length
    ? await db.socialAccount.groupBy({
        by: ["bloggerId", "status"],
        where: { bloggerId: { in: [...new Set(list.map((a) => a.bloggerId))] } },
        _count: { _all: true },
      })
    : [];
  const c = (s: string) =>
    s === "ALL" ? counts.reduce((t, x) => t + x._count._all, 0) : (counts.find((x) => x.status === s)?._count._all ?? 0);
  const perB = (bid: string, s: string) => per.find((x) => x.bloggerId === bid && x.status === s)?._count._all ?? 0;
  const href = (p: Record<string, string>) =>
    "/admin/accounts?" +
    new URLSearchParams(Object.entries({ status, q, platform, ...p }).filter(([, v]) => v) as [string, string][]).toString();
  const link = (u: string) => (
    <a className="underline break-all text-blue-700" href={u} target="_blank" rel="noopener noreferrer nofollow">
      {u.replace(/^https?:\/\/(www\.)?/, "")}
    </a>
  );

  return (
    <>
      <h1 className="text-xl font-semibold">Social accounts</h1>
      {searchParams.msg && <p className="card text-sm">{searchParams.msg}</p>}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {TABS.map(([k, l]) => (
          <Link key={k} href={href({ status: k, page: "" })} className={"underline " + (k === status ? "font-bold" : "")}>
            {l} ({c(k)})
          </Link>
        ))}
      </div>
      <form className="card !p-3 grid grid-cols-2 gap-2 sm:grid-cols-[2fr_1fr_auto] items-end text-xs">
        <input type="hidden" name="status" value={status} />
        <label className="col-span-2 sm:col-span-1">
          Search
          <input name="q" defaultValue={q} placeholder="Username, link or blogger name" className="inp !py-1 w-full" />
        </label>
        <label>
          Platform
          <select name="platform" defaultValue={platform} className="inp !py-1 w-full">
            <option value="">All</option>
            {BLOGGER_PLATFORMS.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
        <div className="flex gap-1">
          <button className="btn flex-1 !py-1">Search</button>
          <a href={`/admin/accounts?status=${status}`} className="btn !bg-slate-200 !text-slate-800 !py-1">
            Reset
          </a>
        </div>
      </form>

      {/* desktop: compact table */}
      <div className="card !p-0 hidden md:block overflow-hidden">
        <table>
          <thead>
            <tr>
              <th>Platform / Username</th>
              <th>Blogger / Agent</th>
              <th>Status</th>
              <th>Submitted</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((a) => (
              <tr key={a.id}>
                <td className="max-w-xs">
                  <div className="font-medium">
                    {a.platform} · {accountName(a)}
                  </div>
                  <div className="text-xs">{link(a.url)}</div>
                </td>
                <td>
                  {a.blogger.name}
                  <div className="text-xs text-slate-500">
                    Agent: {a.blogger.agent?.name ?? "—"} <PlanBadge code={a.blogger.agent?.plan?.code} />
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {perB(a.bloggerId, "APPROVED")} approved · {perB(a.bloggerId, "PENDING")} pending · {perB(a.bloggerId, "REJECTED")} rejected
                  </div>
                </td>
                <td>
                  <span className={"rounded-full px-2 py-0.5 text-xs font-semibold " + tone[a.status]}>{a.status}</span>
                  {a.status === "REJECTED" && a.rejectReason && <div className="text-xs text-red-700">{a.rejectReason}</div>}
                </td>
                <td className="text-xs whitespace-nowrap">{istDateTime(a.createdAt)}</td>
                <td>
                  <Review id={a.id} status={a.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* phones: one card per account */}
      <div className="md:hidden space-y-2">
        {list.map((a) => (
          <div key={a.id} className="card !p-3 space-y-1 text-sm">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-semibold">
                  {a.platform} · <span className="break-all">{accountName(a)}</span>
                </div>
                <div className="text-xs">{link(a.url)}</div>
              </div>
              <span className={"shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold " + tone[a.status]}>{a.status}</span>
            </div>
            <div className="text-xs text-slate-600">
              {a.blogger.name} · Agent: {a.blogger.agent?.name ?? "—"} · {istDateTime(a.createdAt)}
            </div>
            {a.status === "REJECTED" && a.rejectReason && <div className="text-xs text-red-700">{a.rejectReason}</div>}
            <Review id={a.id} status={a.status} />
          </div>
        ))}
      </div>
      {!list.length && <p className="card text-sm text-slate-500">No accounts here.</p>}
      <Pager page={page} pages={Math.ceil(total / PER_PAGE)} href={(p) => href({ page: String(p) })} />
    </>
  );
}
