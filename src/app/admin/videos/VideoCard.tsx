import type { Prisma, VideoStat } from "@prisma/client";
import Btn from "@/app/admin/Btn";
import { archiveAt, istDateTime, trackDay } from "@/lib/week";
import { accountName } from "@/lib/platforms";
import PlanBadge from "../PlanBadge";
import { ConfirmButton } from "../Confirm";
import { deleteVideos, setActualViews, setViews, fetchOneAction } from "../actions";
import {
  Bars,
  Bubble,
  Calendar,
  Check,
  Chevron,
  Clock,
  Coins,
  Cross,
  Eye,
  LinkIcon,
  Pencil,
  PlatformLogo,
  Refresh,
  Save,
  Thumb,
  UpDown,
} from "./icons";

export type CardVideo = Prisma.VideoGetPayload<{
  include: {
    blogger: { include: { agent: { include: { plan: true } } } };
    reviewedBy: true;
    account: true;
  };
}>;

const fmt = (n: number) => n.toLocaleString("en-IN");
const inp = "mt-0.5 w-full rounded-md border border-slate-300 px-2 py-1 text-sm disabled:bg-slate-100";

/** Figure tile: icon, label, number, small note. */
function Tile({
  icon,
  label,
  value,
  note,
  tone = "text-slate-900",
}: {
  icon: React.ReactNode;
  label: string;
  value: React.ReactNode;
  note?: React.ReactNode;
  tone?: string;
}) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 min-w-0">
      <div className="text-blue-600 mt-0.5">{icon}</div>
      <div className="min-w-0">
        <div className="text-[11px] uppercase tracking-wide text-slate-500">{label}</div>
        <div className={"text-lg font-bold leading-tight break-words " + tone}>{value}</div>
        {note && <div className="text-[11px] text-slate-500">{note}</div>}
      </div>
    </div>
  );
}

/** Collapsible block inside the card. */
function Section({
  icon,
  title,
  badge,
  open,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  badge?: React.ReactNode;
  open?: boolean;
  children: React.ReactNode;
}) {
  return (
    <details open={open} className="group border-t border-slate-100 first:border-t-0">
      <summary className="flex items-center justify-between gap-2 px-3 py-2 cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden hover:bg-slate-50">
        <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-800">
          <span className="text-blue-600">{icon}</span>
          {title}
          {badge}
        </span>
        <Chevron className="w-4 h-4 text-slate-500 rotate-180 group-open:rotate-0 transition-transform" />
      </summary>
      <div className="px-3 pb-3 space-y-2">{children}</div>
    </details>
  );
}

const TimeRow = ({ ok = true, children }: { ok?: boolean; children: React.ReactNode }) => (
  <div className="flex items-start gap-1.5 text-xs text-slate-700">
    {ok ? (
      <Check className="w-4 h-4 text-green-600 shrink-0" />
    ) : (
      <Clock className="w-4 h-4 text-slate-400 shrink-0" />
    )}
    <span>{children}</span>
  </div>
);

/** One approved video (Tracking, Completed or Archive tab). */
export default function VideoCard({
  v,
  stats,
  tab,
  now,
  isSuper,
  pick,
  reject,
}: {
  v: CardVideo;
  stats: VideoStat[];
  tab: "TRACKING" | "COMPLETED" | "ARCHIVE";
  now: Date;
  isSuper: boolean;
  pick?: React.ReactNode; // bulk-delete checkbox (super admin)
  reject?: React.ReactNode; // reject button (only while the video has no earnings)
}) {
  const done = tab !== "TRACKING";
  const archived = tab === "ARCHIVE";
  const diff =
    v.baseViews !== null && v.finalViews !== null
      ? Math.max(0, v.finalViews - v.baseViews)
      : null;
  const failed = v.fetchStatus === "FAILED";
  const gaveUp = done && v.frozen && v.finalViews === null; // 7-day fetch failed for 24 h: automatic fetching stopped
  const needManual =
    (v.baseViews === null && (failed || done)) ||
    (done && v.finalViews === null && (failed || gaveUp));
  const needPayable = done && !v.viewsEdited;

  return (
    <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
      {/* ── header ── */}
      <div className="flex flex-wrap items-start justify-between gap-2 px-3 pt-3">
        <div className="flex items-start gap-2 min-w-0">
          {pick && <div className="pt-1">{pick}</div>}
          <div className="scale-75 origin-top-left -mr-2 -mb-2">
            <PlatformLogo platform={v.platform} />
          </div>
          <div className="min-w-0 text-sm">
            <div className="flex flex-wrap items-center gap-x-1.5">
              <span className="font-bold text-slate-900">{v.blogger.name}</span>
              <span className="text-slate-400">·</span>
              <span className="text-slate-600">Agent: {v.blogger.agent?.name ?? "—"}</span>
              <PlanBadge code={v.blogger.agent?.plan?.code} />
            </div>
            <div className="flex flex-wrap items-center gap-x-2">
              <span className="font-semibold text-slate-800">{v.platform}</span>
              <span className="text-slate-700 break-all">{accountName(v.account)}</span>
              <a
                className="inline-flex items-center gap-0.5 text-blue-600 hover:underline"
                href={v.url}
                target="_blank"
                rel="noopener noreferrer nofollow"
              >
                <LinkIcon className="w-3.5 h-3.5" /> Open ↗
              </a>
            </div>
            <div className="text-xs text-slate-500 break-all">{v.url}</div>
            <div className="flex flex-wrap items-center gap-x-2 text-xs">
              {v.ownerVerified ? (
                <span className="inline-flex items-center gap-0.5 text-green-700">
                  <Check className="w-3.5 h-3.5" /> linked account
                </span>
              ) : (
                <span className="text-amber-700">⚠ owner not verified</span>
              )}
              <span className="text-slate-500">Reviewed by {v.reviewedBy?.name ?? "—"}</span>
            </div>
          </div>
        </div>
        <div className="flex flex-col items-end gap-1 ml-auto text-xs">
          <span
            className={
              "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-semibold " +
              (archived
                ? "border-slate-300 bg-slate-100 text-slate-700"
                : done
                  ? "border-green-200 bg-green-50 text-green-700"
                  : "border-blue-200 bg-blue-50 text-blue-700")
            }
          >
            <Calendar className="w-3.5 h-3.5" />
            {archived ? "Completed · archived" : done ? "7 days completed" : `Day ${trackDay(v.trackEndsAt, now)} of 7`}
          </span>
          <span className="inline-flex items-center gap-1 text-slate-600">
            <Clock className="w-3.5 h-3.5" />
            {done ? "ended" : "ends"} {istDateTime(v.trackEndsAt)}
          </span>
          {failed && (
            <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 font-medium text-red-700">
              <Cross className="w-3 h-3 text-red-600" /> Fetch failed
            </span>
          )}
          <div className="flex flex-wrap justify-end gap-1">
            {!v.frozen && (
              <form action={fetchOneAction}>
                <input type="hidden" name="id" value={v.id} />
                <Btn className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2 py-1 text-xs font-semibold text-white hover:bg-blue-500">
                  <Refresh className="w-3.5 h-3.5" /> Fetch now
                </Btn>
              </form>
            )}
            {reject}
            {isSuper && (
              <form action={deleteVideos}>
                <input type="hidden" name="tab" value={tab} />
                <input type="hidden" name="mode" value="one" />
                <input type="hidden" name="ids" value={v.id} />
                <input type="hidden" name="confirm" value="DELETE" />
                <ConfirmButton
                  className="btn-r !px-2 !py-1 !text-xs"
                  message="Permanently delete this video? Its earnings stay in the blogger's balance. This cannot be undone."
                >
                  Delete
                </ConfirmButton>
              </form>
            )}
          </div>
        </div>
      </div>

      {/* ── four figures ── */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 p-3">
        <Tile
          icon={<Eye className="w-5 h-5" />}
          label="Initial views"
          value={v.baseViews === null ? "—" : fmt(v.baseViews)}
          note={v.baseViews !== null && v.baseManual ? "entered manually" : undefined}
        />
        <Tile
          icon={<Calendar className="w-5 h-5" />}
          label="7-day views"
          value={v.finalViews === null ? "—" : fmt(v.finalViews)}
          note={
            v.finalViews !== null
              ? v.finalManual
                ? "entered manually"
                : undefined
              : done
                ? gaveUp
                  ? "fetch failed: enter manually"
                  : "next hourly fetch"
                : undefined
          }
        />
        <Tile
          icon={<UpDown className="w-5 h-5" />}
          label="View difference"
          value={diff === null ? "—" : fmt(diff)}
          tone={diff === null ? "text-slate-900" : "text-blue-700"}
        />
        <Tile
          icon={<Coins className="w-5 h-5" />}
          label="Payable views"
          value={v.viewsEdited ? fmt(v.views) : "—"}
          tone={v.viewsEdited ? "text-green-700" : "text-slate-900"}
          note={
            v.viewsEdited
              ? isSuper
                ? `payment ₹${v.earnings.toString()}`
                : undefined
              : done
                ? "not entered yet: no payment"
                : undefined
          }
        />
      </div>

      {/* ── payable views (always visible once the 7 days are over) ── */}
      {done && (
        <form action={setViews} className="mx-3 mb-3 grid grid-cols-2 gap-2 rounded-lg bg-green-50/60 p-2 sm:grid-cols-[2fr_1fr_1fr_auto] sm:items-end">
          <input type="hidden" name="id" value={v.id} />
          <label className="col-span-2 sm:col-span-1 text-xs text-slate-700">
            Payable views {needPayable && <span className="font-medium text-amber-700">(not entered)</span>}
            <input name="views" type="number" min={0} required defaultValue={v.viewsEdited ? v.views : (diff ?? 0)} className={inp} />
          </label>
          <label className="text-xs text-slate-700">
            Likes
            <input name="likes" type="number" min={0} defaultValue={v.likes} className={inp} />
          </label>
          <label className="text-xs text-slate-700">
            Comments
            <input name="comments" type="number" min={0} defaultValue={v.comments} className={inp} />
          </label>
          <Btn className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-1 rounded-md bg-green-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-green-500">
            <Save className="w-4 h-4" /> Save payable views
          </Btn>
          {needPayable && (
            <p className="col-span-2 sm:col-span-4 text-[11px] text-slate-500">
              {diff === null
                ? "No view difference yet (initial or 7-day views missing): check the video and enter the views."
                : "Filled with the view difference. Nothing is paid until you press Save."}
            </p>
          )}
        </form>
      )}

      {/* ── collapsible details ── */}
      <div className="border-t border-slate-200 bg-slate-50/40">
        <Section icon={<Clock className="w-4 h-4" />} title="Timeline & fetch status" open={failed}>
          <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
            <TimeRow>Submitted: {istDateTime(v.createdAt)} (via {v.submittedVia === "BOT" ? "bot" : "app"})</TimeRow>
            <TimeRow>Approved (tracking start): {istDateTime(v.reviewedAt)}</TimeRow>
            <TimeRow ok={done}>Tracking end: {istDateTime(v.trackEndsAt)}</TimeRow>
            <TimeRow ok={archived}>
              {archived ? "Archived" : "Moves to archive"}: {istDateTime(v.archivedAt ?? archiveAt(v.trackEndsAt))}
            </TimeRow>
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-700">
            <span className="inline-flex items-center gap-1"><Eye className="w-3.5 h-3.5 text-blue-600" /> Live views <b className="text-blue-700">{fmt(v.liveViews)}</b></span>
            <span className="inline-flex items-center gap-1"><Thumb className="w-3.5 h-3.5 text-blue-600" /> Likes <b>{fmt(v.likes)}</b></span>
            <span className="inline-flex items-center gap-1"><Bubble className="w-3.5 h-3.5 text-blue-600" /> Comments <b>{fmt(v.comments)}</b></span>
            <span>Last success: <b>{v.lastFetchedAt ? istDateTime(v.lastFetchedAt) : "—"}</b></span>
            {v.frozen && <span className="text-slate-500">Fetching closed</span>}
          </div>
          {failed ? (
            <div className="flex items-start gap-1.5 rounded-md bg-red-50 px-2 py-1.5 text-xs text-red-800">
              <Cross className="w-4 h-4 text-red-600 shrink-0" />
              <div>
                Last fetch failed {istDateTime(v.fetchTriedAt)}
                {v.fetchError && (
                  <>
                    : <b>{v.fetchError}</b>
                  </>
                )}
                {gaveUp && (
                  <div>Automatic fetching stopped after 24 hours of failures. Enter the 7-day views manually below.</div>
                )}
              </div>
            </div>
          ) : v.fetchStatus === "OK" ? (
            <div className="text-[11px] text-slate-500">
              Last fetch succeeded {istDateTime(v.fetchTriedAt)}.{" "}
              {!done && v.baseViews !== null && "“Fetch now” only refreshes the live numbers (no money changes)."}
            </div>
          ) : (
            <div className="text-[11px] text-slate-500">Not fetched yet.</div>
          )}
        </Section>

        <Section
          icon={<Pencil className="w-4 h-4" />}
          title="Enter views manually"
          open={needManual}
          badge={needManual ? <span className="text-xs font-medium text-red-700">(needed)</span> : undefined}
        >
          <form action={setActualViews} className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <input type="hidden" name="id" value={v.id} />
            <input type="hidden" name="tab" value={tab} />
            <label className="text-xs text-slate-700">
              Initial views
              <input name="initial" type="number" min={0} placeholder={v.baseViews === null ? "views at approval" : fmt(v.baseViews)} className={inp} />
            </label>
            <label className="text-xs text-slate-700">
              7-day views
              <input
                name="final"
                type="number"
                min={0}
                disabled={!done}
                placeholder={!done ? "after the 168 hours" : v.finalViews === null ? "views after 7 days" : fmt(v.finalViews)}
                className={inp}
              />
            </label>
            <Btn className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-1 rounded-md bg-slate-900 px-3 py-1.5 text-sm font-semibold text-white hover:bg-slate-700">
              <Save className="w-4 h-4" /> Save actual views
            </Btn>
          </form>
          <p className="text-[11px] text-slate-500">
            Use this when fetching failed. Actual views only make the difference; they never create a payment.
          </p>
        </Section>

        <Section icon={<Bars className="w-4 h-4" />} title={`Day-wise history (${stats.length})`}>
          {stats.length ? (
            <div className="overflow-x-auto rounded-md border border-slate-200 bg-white">
              <table className="w-full text-xs [&_td]:px-2 [&_td]:py-1 [&_th]:px-2 [&_th]:py-1">
                <thead className="bg-slate-50">
                  <tr>
                    {["Date", "Live views", "Payable", "Likes", "Comments"].map((h) => (
                      <th key={h} className="font-semibold text-slate-700">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {stats.map((s) => (
                    <tr key={s.id}>
                      <td>{s.day.toISOString().slice(0, 10)}</td>
                      <td>{fmt(s.liveViews)}</td>
                      <td>{fmt(s.payViews)}</td>
                      <td>{fmt(s.likes)}</td>
                      <td>{fmt(s.comments)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-xs text-slate-500">No fetches saved yet.</p>
          )}
        </Section>
      </div>
    </div>
  );
}
