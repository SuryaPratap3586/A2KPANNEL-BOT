import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import Btn from "@/app/admin/Btn";
import { pageSuper } from "@/lib/auth";
import { bloggerBalances } from "@/lib/balance";
import {
  assignAgent,
  setBloggerBonus,
  setBloggerLink,
  setBloggerStatus,
} from "../actions";
import AdjustForm from "../AdjustForm";
import PlanBadge from "../PlanBadge";
import Pager from "../Pager";
import StatusButtons from "../StatusButtons";
export const dynamic = "force-dynamic";
const fmt = (n: number) => n.toLocaleString("en-IN");
const inr = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const PER_PAGE = 20;

export default async function Bloggers({
  searchParams,
}: {
  searchParams: { q?: string; status?: string; agent?: string; page?: string; msg?: string };
}) {
  await pageSuper();
  const q = (searchParams.q ?? "").trim().slice(0, 60);
  const status = searchParams.status === "ACTIVE" || searchParams.status === "SUSPENDED" ? searchParams.status : "";
  const agentF = searchParams.agent ?? "";
  const page = Math.max(1, parseInt(searchParams.page ?? "1", 10) || 1);
  const where: Prisma.BloggerWhereInput = {
    status: status || { not: "DELETED" },
    ...(agentF === "none" ? { agentId: null } : agentF ? { agentId: agentF } : {}),
    ...(q
      ? {
          OR: [
            { name: { contains: q, mode: "insensitive" } },
            { username: { contains: q.replace(/^@/, ""), mode: "insensitive" } },
            ...(/^\d{3,20}$/.test(q) ? [{ telegramId: BigInt(q) }] : []),
          ],
        }
      : {}),
  };
  const [list, total, agents] = await Promise.all([
    db.blogger.findMany({
      where,
      include: { agent: { include: { plan: true } } },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * PER_PAGE,
      take: PER_PAGE,
    }),
    db.blogger.count({ where }),
    db.agent.findMany({
      where: { status: "ACTIVE" },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);
  const ids = list.map((b) => b.id);
  const [bal, appr, all, gone] = await Promise.all([
    bloggerBalances(ids), // 4 queries for the whole page
    db.video.groupBy({
      by: ["bloggerId"],
      where: { bloggerId: { in: ids }, status: "APPROVED" },
      _sum: { views: true, liveViews: true, earnings: true },
      _count: { _all: true },
    }),
    db.video.groupBy({
      by: ["bloggerId"],
      where: { bloggerId: { in: ids } },
      _count: { _all: true },
    }),
    db.videoLedger.groupBy({
      by: ["bloggerId"],
      where: { bloggerId: { in: ids }, status: "APPROVED" },
      _sum: { payableViews: true, liveViews: true, earnings: true },
    }), // permanently deleted videos: their money still counts
  ]);
  const href = (p: number) =>
    "/admin/bloggers?" +
    new URLSearchParams(
      Object.entries({ q, status, agent: agentF, page: String(p) }).filter(([, v]) => v) as [string, string][],
    ).toString();

  return (
    <>
      <h1 className="text-xl font-semibold">Bloggers</h1>
      {searchParams.msg && <p className="card text-sm">{searchParams.msg}</p>}
      <p className="text-xs text-slate-500">
        Bloggers register by /start. Live views = fetched from the platform. Payable views = what the blogger is paid on
        (edit them on the Videos page). Totals include permanently deleted videos.
      </p>

      <form className="card !p-3 grid grid-cols-2 gap-2 sm:grid-cols-[2fr_1fr_1fr_auto] items-end text-xs">
        <label className="col-span-2 sm:col-span-1">
          Search
          <input name="q" defaultValue={q} placeholder="Name, @username or Telegram ID" className="inp !py-1 w-full" />
        </label>
        <label>
          Status
          <select name="status" defaultValue={status} className="inp !py-1 w-full">
            <option value="">All</option>
            <option value="ACTIVE">Active</option>
            <option value="SUSPENDED">Suspended</option>
          </select>
        </label>
        <label>
          Agent
          <select name="agent" defaultValue={agentF} className="inp !py-1 w-full">
            <option value="">All</option>
            <option value="none">No agent</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <div className="col-span-2 sm:col-span-1 flex gap-1">
          <button className="btn flex-1 !py-1">Search</button>
          <a href="/admin/bloggers" className="btn !bg-slate-200 !text-slate-800 !py-1">
            Reset
          </a>
        </div>
      </form>
      <p className="text-sm text-slate-600">{total} blogger(s)</p>

      <div className="grid gap-3 lg:grid-cols-2">
        {list.map((b) => {
          const a = appr.find((x) => x.bloggerId === b.id);
          const t = all.find((x) => x.bloggerId === b.id);
          const g = gone.find((x) => x.bloggerId === b.id);
          const earned = Number(a?._sum.earnings ?? 0) + Number(g?._sum.earnings ?? 0);
          const figs: [string, string][] = [
            ["Videos", `${a?._count._all ?? 0} / ${t?._count._all ?? 0}`],
            ["Live views", fmt((a?._sum.liveViews ?? 0) + (g?._sum.liveViews ?? 0))],
            ["Payable views", fmt((a?._sum.views ?? 0) + (g?._sum.payableViews ?? 0))],
            ["Earned ₹", inr(earned)],
            ["Balance ₹", inr(bal.get(b.id) ?? 0)],
          ];
          return (
            <div key={b.id} className="card !p-3 space-y-2 min-w-0">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-semibold text-slate-900 break-words">
                    {b.name}
                    {b.username && <span className="font-normal text-slate-500"> @{b.username}</span>}
                  </div>
                  <div className="text-xs text-slate-500">
                    TG {b.telegramId.toString()} · Agent: {b.agent?.name ?? "none"} <PlanBadge code={b.agent?.plan?.code} />
                  </div>
                </div>
                <StatusButtons id={b.id} status={b.status} action={setBloggerStatus} who={`blogger ${b.name}`} />
              </div>
              <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5">
                {figs.map(([k, v]) => (
                  <div key={k} className="rounded-md bg-slate-50 px-2 py-1">
                    <div className="text-[10px] uppercase tracking-wide text-slate-500">{k}</div>
                    <div className="text-sm font-semibold break-words">{v}</div>
                  </div>
                ))}
              </div>
              <details className="text-xs">
                <summary className="cursor-pointer select-none font-medium text-slate-700">
                  Manage (agent, bonus, link, balance)
                </summary>
                <div className="mt-2 space-y-2">
                  <form action={assignAgent} className="flex flex-wrap items-center gap-1">
                    <input type="hidden" name="id" value={b.id} />
                    <span className="w-20 text-slate-500">Agent</span>
                    <select name="agentId" defaultValue={b.agentId ?? ""} className="inp !py-1 flex-1 min-w-0">
                      <option value="">— none —</option>
                      {agents.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                    </select>
                    <Btn className="btn !px-2 !py-1 !text-xs">Set</Btn>
                  </form>
                  <form action={setBloggerBonus} className="flex flex-wrap items-center gap-1">
                    <input type="hidden" name="id" value={b.id} />
                    <span className="w-20 text-slate-500">Agent bonus ₹</span>
                    <input name="bonus" type="number" step="0.01" min="0" defaultValue={b.agentBonus.toString()} className="inp !py-1 w-24" />
                    <Btn className="btn !px-2 !py-1 !text-xs">Save</Btn>
                    <span className={b.bonusCreditedAt ? "text-green-700" : "text-amber-700"}>
                      {!b.agentId ? "no agent" : b.bonusCreditedAt ? "credited" : "waiting (account + videos approved)"}
                    </span>
                  </form>
                  <form action={setBloggerLink} className="flex flex-wrap items-center gap-1">
                    <input type="hidden" name="id" value={b.id} />
                    <span className="w-20 text-slate-500">Social link</span>
                    <input name="link" defaultValue={b.assignedLink ?? ""} placeholder="https://..." className="inp !py-1 flex-1 min-w-0" />
                    <Btn className="btn !px-2 !py-1 !text-xs">Save</Btn>
                  </form>
                  <div className="flex flex-wrap items-start gap-1">
                    <span className="w-20 text-slate-500 pt-1">Adjust ₹</span>
                    <AdjustForm kind="blogger" id={b.id} />
                  </div>
                </div>
              </details>
            </div>
          );
        })}
      </div>
      {!list.length && <p className="card text-sm text-slate-500">No bloggers found.</p>}
      <Pager page={page} pages={Math.ceil(total / PER_PAGE)} href={href} />
    </>
  );
}
