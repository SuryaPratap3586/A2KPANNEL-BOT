import { db } from "@/lib/db";
import { pageSuper } from "@/lib/auth";
import { MODULES, auditWhere, deletableWhere, isProtected, moduleOf } from "@/lib/audit";
import { istDateTime } from "@/lib/week";
import { deleteAuditLogs } from "../actions";
import { BulkDelete, ConfirmButton, PickBox } from "../Confirm";
import Pager from "../Pager";
export const dynamic = "force-dynamic";

const PER_PAGE = 50;

export default async function Audit({
  searchParams,
}: {
  searchParams: { from?: string; to?: string; actor?: string; action?: string; module?: string; page?: string; msg?: string };
}) {
  await pageSuper();
  const f = {
    from: searchParams.from ?? "",
    to: searchParams.to ?? "",
    actor: searchParams.actor ?? "",
    action: searchParams.action ?? "",
    module: searchParams.module ?? "",
  };
  const page = Math.max(1, parseInt(searchParams.page ?? "1", 10) || 1);
  const where = auditWhere(f);
  // Ordinary logs older than 3 days (money / security logs: 90 days) are deleted by the cron, not on page open.
  const [logs, total, deletable, actors, actions] = await Promise.all([
    db.auditLog.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * PER_PAGE, take: PER_PAGE }),
    db.auditLog.count({ where }),
    db.auditLog.count({ where: { AND: [where, deletableWhere] } }),
    db.auditLog.groupBy({ by: ["actor"], orderBy: { actor: "asc" } }),
    db.auditLog.groupBy({ by: ["action"], orderBy: { action: "asc" } }),
  ]);
  const qs = (p: number) =>
    "/admin/audit?" +
    new URLSearchParams(
      Object.entries({ ...f, page: String(p) }).filter(([, v]) => v) as [string, string][],
    ).toString();
  const formId = "bulk-audit";
  const sel = "inp !py-1 w-full";

  return (
    <>
      <h1 className="text-xl font-semibold">Audit Logs</h1>
      {searchParams.msg && <p className="card text-sm">{searchParams.msg}</p>}
      <p className="text-sm text-slate-500">
        Ordinary logs are kept 3 days, money and security logs (payments, adjustments, logins, admin changes, deletions) 90
        days. Protected logs 🔒 cannot be deleted by hand. Deleting logs never changes any other data.
      </p>

      <form className="card !p-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6 items-end text-xs">
        <label>
          From
          <input type="date" name="from" defaultValue={f.from} className={sel} />
        </label>
        <label>
          To
          <input type="date" name="to" defaultValue={f.to} className={sel} />
        </label>
        <label>
          Admin
          <select name="actor" defaultValue={f.actor} className={sel}>
            <option value="">All</option>
            {actors.map((a) => (
              <option key={a.actor}>{a.actor}</option>
            ))}
          </select>
        </label>
        <label>
          Module
          <select name="module" defaultValue={f.module} className={sel}>
            <option value="">All</option>
            {Object.keys(MODULES).map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <label>
          Action
          <select name="action" defaultValue={f.action} className={sel}>
            <option value="">All</option>
            {actions.map((a) => (
              <option key={a.action}>{a.action}</option>
            ))}
          </select>
        </label>
        <div className="flex gap-1">
          <button className="btn flex-1 !py-1">Filter</button>
          <a href="/admin/audit" className="btn !bg-slate-200 !text-slate-800 !py-1">
            Reset
          </a>
        </div>
      </form>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm text-slate-600">
          {total} log(s) · {deletable} can be deleted
        </span>
        <BulkDelete
          key={qs(page)}
          formId={formId}
          action={deleteAuditLogs}
          hidden={f}
          total={deletable}
          what="logs (of this filter, protected ones are kept)"
          note="Only audit log entries are deleted. Videos, payments, balances and accounts are not touched."
        />
      </div>

      <div className="card !p-0 overflow-hidden">
        <div className="hidden md:grid grid-cols-[1.5rem_10rem_12rem_6rem_14rem_1fr_4rem] gap-2 border-b px-3 py-2 text-xs font-medium text-slate-500">
          <span />
          <span>Time (IST)</span>
          <span>Admin</span>
          <span>Module</span>
          <span>Action</span>
          <span>Detail</span>
          <span />
        </div>
        {logs.map((l) => {
          const locked = isProtected(l.action);
          const del = !locked && (
            <form action={deleteAuditLogs}>
              {Object.entries(f).map(([k, v]) => (
                <input key={k} type="hidden" name={k} value={v} />
              ))}
              <input type="hidden" name="mode" value="one" />
              <input type="hidden" name="ids" value={l.id} />
              <input type="hidden" name="confirm" value="DELETE" />
              <ConfirmButton className="text-red-600 hover:underline" message="Delete this log entry?">
                Delete
              </ConfirmButton>
            </form>
          );
          return (
            <div key={l.id} className="flex md:grid md:grid-cols-[1.5rem_10rem_12rem_6rem_14rem_1fr_4rem] gap-2 border-b border-slate-100 px-3 py-2 text-xs items-start">
              <span className="w-4 shrink-0">{locked ? "🔒" : <PickBox formId={formId} value={l.id} />}</span>
              {/* phone: stacked */}
              <div className="md:hidden min-w-0 flex-1 space-y-0.5">
                <div className="flex justify-between gap-2">
                  <b className="break-all">{l.action}</b>
                  {del}
                </div>
                <div className="text-slate-500">
                  {istDateTime(l.createdAt)} · {moduleOf(l.action)}
                </div>
                <div className="break-all">{l.actor}</div>
                {l.detail && <div className="text-slate-600 break-all">{l.detail}</div>}
              </div>
              {/* desktop: columns */}
              <span className="hidden md:block text-slate-600">{istDateTime(l.createdAt)}</span>
              <span className="hidden md:block break-all">{l.actor}</span>
              <span className="hidden md:block text-slate-500">{moduleOf(l.action)}</span>
              <span className="hidden md:block font-medium break-all">{l.action}</span>
              <span className="hidden md:block text-slate-600 break-all">{l.detail}</span>
              <span className="hidden md:block justify-self-end">{del}</span>
            </div>
          );
        })}
        {!logs.length && <p className="text-sm text-slate-500 p-3">No logs.</p>}
      </div>
      <Pager page={page} pages={Math.ceil(total / PER_PAGE)} href={qs} />
    </>
  );
}
