import type { Prisma } from "@prisma/client";
import { ARCHIVE_AFTER_MS } from "./week";

// Which videos each tab of Admin -> Videos shows. Used by the page AND by "Delete all", so a bulk delete removes exactly what you see.
export const TABS = ["PENDING", "TRACKING", "COMPLETED", "ARCHIVE", "REJECTED", "REPOSTS"] as const;
export type Tab = (typeof TABS)[number];
export type VideoTab = Exclude<Tab, "REPOSTS">;
export const isVideoTab = (t: string): t is VideoTab => t !== "REPOSTS" && (TABS as readonly string[]).includes(t);

/** Archive filters. */
export const ARCHIVE_FILTERS = {
  FETCHED: "Views fetched successfully",
  NOT_FETCHED: "Views not fetched",
  FAILED: "Fetch failed",
  PAYABLE: "Payable views entered",
  NO_PAYABLE: "Payable views not entered",
} as const;
export type ArchiveFilter = keyof typeof ARCHIVE_FILTERS;
export const isArchiveFilter = (f: string | undefined): f is ArchiveFilter => !!f && f in ARCHIVE_FILTERS;

const FILTER: Record<ArchiveFilter, Prisma.VideoWhereInput> = {
  FETCHED: { baseViews: { not: null }, finalViews: { not: null }, baseManual: false, finalManual: false },
  NOT_FETCHED: { lastFetchedAt: null, fetchStatus: null },
  FAILED: { fetchStatus: "FAILED" },
  PAYABLE: { viewsEdited: true },
  NO_PAYABLE: { viewsEdited: false },
};

/** Videos in the Archive (not hidden): archive date saved by the cron, or completed more than 3 days ago. */
export const archivedWhere = (now = new Date()): Prisma.VideoWhereInput => ({
  status: "APPROVED",
  deletedAt: null,
  OR: [{ archivedAt: { not: null } }, { trackEndsAt: { lte: new Date(now.getTime() - ARCHIVE_AFTER_MS) } }],
});

/** Deleted videos are never shown. Completed ones stay on Completed for 3 days after the end, then they are in the Archive
 *  (decided by the clock, so it is right even before the hourly cron has saved the archive date). */
export function tabWhere(tab: VideoTab, now = new Date(), filter?: ArchiveFilter): Prisma.VideoWhereInput {
  const cutoff = new Date(now.getTime() - ARCHIVE_AFTER_MS);
  switch (tab) {
    case "PENDING":
      return { status: "PENDING", deletedAt: null };
    case "REJECTED":
      return { status: "REJECTED", deletedAt: null };
    case "TRACKING":
      return { status: "APPROVED", deletedAt: null, trackEndsAt: { gt: now } };
    case "COMPLETED":
      return { status: "APPROVED", deletedAt: null, archivedAt: null, trackEndsAt: { lte: now, gt: cutoff } };
    case "ARCHIVE":
      return filter ? { AND: [archivedWhere(now), FILTER[filter]] } : archivedWhere(now);
  }
}
