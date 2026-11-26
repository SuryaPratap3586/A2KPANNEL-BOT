import type { Prisma } from "@prisma/client";
import Link from "next/link";
import Btn from "@/app/admin/Btn";
import { db } from "@/lib/db";
import { pageStaff } from "@/lib/auth";
import { ARCHIVE_AFTER_MS, istDateTime, trackState } from "@/lib/week";
import { accountName } from "@/lib/platforms";
import {
  ARCHIVE_FILTERS,
  TABS,
  Tab,
  VideoTab,
  isArchiveFilter,
  tabWhere,
} from "@/lib/videoTabs";
import PlanBadge from "../PlanBadge";
import Pager from "../Pager";
import { BulkDelete, PickBox, RejectButton } from "../Confirm";
import { reviewVideo, fetchAllAction, deleteVideos } from "../actions";
import VideoCard from "./VideoCard";
export const dynamic = "force-dynamic";

// Every approved video has its OWN 168 hours (from the approval time). While they run, the video is in "Tracking";
// when they are over it moves to "Completed". Views: INITIAL (fetched at approval) and 7-DAY (fetched after the 168 hours),
// difference = 7-day - initial. Payment comes only from the payable views the admin enters on Completed.
// 3 days after the 168 hours a completed video moves to "Archive" (all data kept). A super admin can permanently delete
// videos (Tracking, Completed, Archive, Rejected); their money is kept in VideoLedger, so balances never change.
const LABEL: Record<Tab, string> = {
  PENDING: "Pending",
  TRACKING: "Tracking (7 days running)",
  COMPLETED: "Completed (7 days done)",
  ARCHIVE: "Archive",
  REJECTED: "Rejected",
  REPOSTS: "Reposts",
};
const REASONS = [
  "Wrong Logo",
  "Bad Quality",
  "Fake Video",
  "Duplicate Video",
  "Wrong Caption",
  "Wrong Hashtag",
  "Wrong Link",
  "Repost / not own video",
  "Account not linked",
];
const PER_PAGE = 25;
const STATE: Record<string, [string, string]> = {
  PENDING_APPROVAL: ["Pending Approval", "text-amber-700"],
  TRACKING: ["Tracking in Progress", "text-blue-700"],
  COMPLETED: ["7 Days Completed", "text-green-700"],
  REJECTED: ["Rejected", "text-red-700"],
};
type TimelineV = {
  status: string;
  createdAt: Date;
  reviewedAt: Date | null;
  trackEndsAt: Date;
  submittedVia: string;
  rejectedAt: Date | null;
  rejectedBy: string | null;
};
/** Submission, approval and tracking timestamps (IST). Tracking = approval timestamp + exactly 168 hours. */
function Timeline({ v, now }: { v: TimelineV; now: Date }) {
  const [label, tone] = STATE[trackState(v, now)];
  return (
    <div className="text-xs text-slate-500 space-y-0.5 mt-1">
      <div className={"font-semibold " + tone}>{label}</div>
      <div>
        Submitted: {istDateTime(v.createdAt)} (via{" "}
        {v.submittedVia === "BOT" ? "bot" : "app"})
      </div>
      {v.status === "REJECTED" ? (
        <div>
          Rejected: {istDateTime(v.rejectedAt ?? v.reviewedAt)}
          {v.rejectedBy ? ` by ${v.rejectedBy}` : ""}
        </div>
      ) : (
        v.status === "APPROVED" &&
        v.reviewedAt && (
          <>
            <div>Approved: {istDateTime(v.reviewedAt)}</div>
            <div>Tracking end: {istDateTime(v.trackEndsAt)}</div>
          </>
        )
      )}
    </div>
  );
}

// Visible to every admin: all bloggers' videos, approve/reject with reason, fetch views (auto) or type views (manual).
export default async function Videos({
  searchParams,
}: {
  searchParams: { status?: string; msg?: string; f?: string; page?: string };
}) {
  const me = await pageStaff();
  const isSuper = me.role === "SUPER";
  const asked =
    searchParams.status === "APPROVED" ? "TRACKING" : searchParams.status; // old links
  const tab: Tab = (TABS as readonly string[]).includes(asked ?? "")
    ? (asked as Tab)
    : "PENDING";
  const filter =
    tab === "ARCHIVE" && isArchiveFilter(searchParams.f) ? searchParams.f : undefined;
  const page = Math.max(1, parseInt(searchParams.page ?? "1", 10) || 1);
  const now = new Date();
  const isVideoTab = tab !== "REPOSTS";
  const approvedTab = tab === "TRACKING" || tab === "COMPLETED" || tab === "ARCHIVE";
  const canBulk = isSuper && isVideoTab && tab !== "PENDING";
  const orderBy: Prisma.VideoOrderByWithRelationInput =
    tab === "PENDING"
      ? { createdAt: "asc" }
      : tab === "TRACKING"
        ? { trackEndsAt: "asc" }
        : tab === "COMPLETED" || tab === "ARCHIVE"
          ? { trackEndsAt: "desc" }
          : { createdAt: "desc" };
  const videoTabs = TABS.filter((t): t is VideoTab => t !== "REPOSTS");

  // the page's queries run at the same time instead of one after another
  const [list, reposts, tabCounts, repostCount, shown] = await Promise.all([
    isVideoTab
      ? db.video.findMany({
          where: tabWhere(tab, now, filter),
          include: {
            blogger: { include: { agent: { include: { plan: true } } } },
            reviewedBy: true,
            account: true,
          },
          orderBy,
          skip: (page - 1) * PER_PAGE,
          take: PER_PAGE,
        })
      : [],
    !isVideoTab
      ? db.repost.findMany({
          include: { blogger: true, original: { include: { blogger: true } } },
          orderBy: { createdAt: "desc" },
          skip: (page - 1) * PER_PAGE,
          take: PER_PAGE,
        })
      : [],
    Promise.all(
      videoTabs.map(async (k) => [k, await db.video.count({ where: tabWhere(k, now) })] as const),
    ),
    db.repost.count(),
    filter ? db.video.count({ where: tabWhere("ARCHIVE", now, filter) }) : Promise.resolve(-1),
  ]);
  const stats =
    approvedTab && list.length
      ? await db.videoStat.findMany({
          where: { videoId: { in: list.map((v) => v.id) } },
          orderBy: { day: "asc" },
        })
      : [];
  const n = (t: Tab) =>
    t === "REPOSTS" ? repostCount : (tabCounts.find(([k]) => k === t)?.[1] ?? 0);
  const total = shown >= 0 ? shown : n(tab); // what this tab (+ filter) has in total
  const open = (u: string) => (
    <a
      className="underline"
      href={u}
      target="_blank"
      rel="noopener noreferrer nofollow"
    >
      Open ↗
    </a>
  );
  const owner = (v: { ownerVerified: boolean }) =>
    v.ownerVerified ? (
      <span className="text-green-700 text-xs">✓ linked account</span>
    ) : (
      <span className="text-amber-700 text-xs">
        ⚠ owner not verified, check manually
      </span>
    );
  const href = (p: Record<string, string | number | undefined>) =>
    "/admin/videos?" +
    new URLSearchParams(
      Object.entries(p).filter(([, v]) => v !== undefined && v !== "") as [string, string][],
    ).toString();
  const formId = "bulk-videos";

  return (
    <>
      <h1 className="text-xl font-semibold">Videos</h1>
      {searchParams.msg && <p className="card text-sm">{searchParams.msg}</p>}
      <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
        {TABS.map((t) => (
          <Link
            key={t}
            href={href({ status: t })}
            className={"underline " + (t === tab ? "font-bold" : "")}
          >
            {LABEL[t]} ({n(t)})
          </Link>
        ))}
      </div>
      {tab === "ARCHIVE" && (
        <div className="flex flex-wrap gap-1.5 text-xs">
          <Link
            href={href({ status: "ARCHIVE" })}
            className={"rounded-full border px-2.5 py-1 " + (!filter ? "border-slate-800 bg-slate-800 text-white" : "border-slate-300 bg-white")}
          >
            All
          </Link>
          {Object.entries(ARCHIVE_FILTERS).map(([k, l]) => (
            <Link
              key={k}
              href={href({ status: "ARCHIVE", f: k })}
              className={"rounded-full border px-2.5 py-1 " + (filter === k ? "border-slate-800 bg-slate-800 text-white" : "border-slate-300 bg-white")}
            >
              {l}
            </Link>
          ))}
        </div>
      )}
      {approvedTab && (
        <details className="card text-xs text-slate-600 !py-2">
          <summary className="cursor-pointer text-sm font-medium">
            How views and payment work
          </summary>
          <ul className="list-disc pl-5 mt-2 space-y-1">
            <li>
              <b>Initial views</b> are fetched when the video is approved. Its
              168 hours (7 days) start at that moment.
            </li>
            <li>
              <b>7-day views</b> are fetched by the hourly cron after the 168
              hours. <b>View difference</b> = 7-day views − initial views.
            </li>
            <li>
              If a fetch fails, the reason is shown under <b>Fetch status</b>{" "}
              and you can type the views under <b>Enter views manually</b>.
            </li>
            <li>
              Fetched views never create a payment. After the 168 hours you
              enter the <b>payable views</b>; the payment is calculated only
              from them.
            </li>
            <li>
              A completed video moves to the <b>Archive</b>{" "}
              {ARCHIVE_AFTER_MS / 86_400_000} days after its tracking end.
              Deleting a video never changes earnings, payments or balances.
            </li>
          </ul>
        </details>
      )}
      {tab === "TRACKING" && (
        <form action={fetchAllAction} className="flex flex-wrap items-center gap-2">
          <Btn className="btn">Run due fetches now</Btn>
          <span className="text-xs text-slate-500">
            Fetches missing initial views and the 7-day views of videos whose
            168 hours are over (the hourly cron does the same).
          </span>
        </form>
      )}
      {tab === "PENDING" && (
        <p className="text-xs text-slate-500">
          Approving a video fetches its initial views and starts its own 168
          hours. Rejecting asks for a reason (the blogger sees it).
        </p>
      )}
      {canBulk && (
        <BulkDelete
          key={`${tab}-${filter}-${page}`}
          formId={formId}
          action={deleteVideos}
          hidden={{ tab, f: filter ?? "" }}
          total={total}
          what={filter ? `"${ARCHIVE_FILTERS[filter]}" videos` : `videos in ${LABEL[tab]}`}
          note="Earnings, payable views and dates are saved in the money ledger first, so balances, payments and agent bonuses do not change. The links stay blocked as duplicates."
        />
      )}

      {/* Pending / Rejected: compact table (scrolls sideways on small screens) */}
      {isVideoTab && !approvedTab && (
        <div className="card overflow-x-auto !p-2 md:!p-3">
          <table className="min-w-[640px]">
            <thead>
              <tr>
                {canBulk && <th className="w-6" />}
                <th>Blogger / Agent</th>
                <th>Platform / Username</th>
                <th>Video</th>
                {tab === "PENDING" ? <th>Moderate</th> : <th>Reviewed by</th>}
                {tab === "REJECTED" && <th>Reason</th>}
              </tr>
            </thead>
            <tbody>
              {list.map((v) => (
                <tr key={v.id}>
                  {canBulk && (
                    <td>
                      <PickBox formId={formId} value={v.id} />
                    </td>
                  )}
                  <td>
                    {v.blogger.name}
                    <div className="text-xs text-slate-500">
                      Agent: {v.blogger.agent?.name ?? "—"}{" "}
                      <PlanBadge code={v.blogger.agent?.plan?.code} />
                    </div>
                  </td>
                  <td>
                    {v.platform}
                    <div className="text-xs text-slate-600 break-all">
                      {accountName(v.account)}
                    </div>
                  </td>
                  <td>
                    {open(v.url)}
                    <div className="text-xs text-slate-500 break-all">
                      {v.url.slice(0, 60)}
                    </div>
                    <Timeline v={v} now={now} />
                    {owner(v)}
                  </td>
                  {tab === "PENDING" ? (
                    <td>
                      <div className="flex flex-wrap gap-1">
                        <form action={reviewVideo}>
                          <input type="hidden" name="id" value={v.id} />
                          <input type="hidden" name="decision" value="APPROVED" />
                          <Btn className="btn-g !px-2.5 !py-1">Approve</Btn>
                        </form>
                        <RejectButton
                          action={reviewVideo}
                          hidden={{ id: v.id, decision: "REJECTED", tab: "PENDING" }}
                          reasons={REASONS}
                          small
                        />
                      </div>
                    </td>
                  ) : (
                    <td>
                      {v.rejectedBy ?? v.reviewedBy?.name ?? "—"}
                      <div className="text-xs text-slate-500">
                        {istDateTime(v.rejectedAt ?? v.reviewedAt)}
                      </div>
                    </td>
                  )}
                  {tab === "REJECTED" && <td>{v.rejectReason}</td>}
                </tr>
              ))}
            </tbody>
          </table>
          {!list.length && (
            <p className="text-sm text-slate-500 p-2">Nothing here.</p>
          )}
        </div>
      )}

      {/* Tracking / Completed / Archive: one compact card per video (see VideoCard.tsx) */}
      {approvedTab && (
        <div className="space-y-3">
          {list.map((v) => (
            <VideoCard
              key={v.id}
              v={v}
              stats={stats.filter((s) => s.videoId === v.id)}
              tab={tab as "TRACKING" | "COMPLETED" | "ARCHIVE"}
              now={now}
              isSuper={isSuper}
              pick={canBulk ? <PickBox formId={formId} value={v.id} /> : null}
              reject={
                Number(v.earnings) === 0 ? (
                  <RejectButton
                    action={reviewVideo}
                    hidden={{ id: v.id, decision: "REJECTED", tab }}
                    reasons={REASONS}
                    small
                  />
                ) : null
              }
            />
          ))}
          {!list.length && (
            <p className="card text-sm text-slate-500">Nothing here.</p>
          )}
        </div>
      )}

      {tab === "REPOSTS" && (
        <div className="card overflow-x-auto !p-2 md:!p-3">
          <p className="text-sm text-slate-500">
            Links that were submitted again (duplicates). They are not counted.
            Records older than 14 days are deleted automatically.
          </p>
          <table className="min-w-[560px]">
            <thead>
              <tr>
                <th>Date</th>
                <th>Submitted again by</th>
                <th>Link</th>
                <th>Original owner</th>
                <th>Original status</th>
              </tr>
            </thead>
            <tbody>
              {reposts.map((r) => (
                <tr key={r.id}>
                  <td>{r.createdAt.toISOString().slice(0, 10)}</td>
                  <td>{r.blogger.name}</td>
                  <td>{open(r.url)}</td>
                  <td>{r.original?.blogger.name ?? "—"}</td>
                  <td>{r.original?.status ?? "deleted"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!reposts.length && (
            <p className="text-sm text-slate-500 p-2">No reposts.</p>
          )}
        </div>
      )}
      <Pager
        page={page}
        pages={Math.ceil(total / PER_PAGE)}
        href={(p) => href({ status: tab, f: filter, page: p })}
      />
    </>
  );
}
