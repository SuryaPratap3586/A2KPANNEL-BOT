import { db } from "./db";

/** Permanently deletes videos WITHOUT touching money. In ONE transaction per batch:
 *  1. a VideoLedger row keeps each video's earnings, payable / fetched views and dates (balances keep counting it),
 *  2. its ViewHistory rows (the earnings history) are kept and only unlinked from the video,
 *  3. repost records are unlinked, day-wise stats (not money) are removed with the video,
 *  4. the video row is deleted.
 *  Payments, withdrawals, adjustments and agent bonuses are separate tables and are never touched.
 *  Returns how many videos were deleted. */
export async function purgeVideos(ids: string[], actor: string): Promise<number> {
  let done = 0;
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    done += await db.$transaction(
      async (tx) => {
        const vids = await tx.video.findMany({ where: { id: { in: batch } } });
        if (!vids.length) return 0;
        const vidIds = vids.map((v) => v.id);
        await tx.videoLedger.createMany({
          data: vids.map((v) => ({
            videoId: v.id,
            bloggerId: v.bloggerId,
            platform: v.platform,
            url: v.url,
            status: v.status,
            payableViews: v.views,
            liveViews: v.liveViews,
            baseViews: v.baseViews,
            finalViews: v.finalViews,
            earnings: v.earnings,
            submittedAt: v.createdAt,
            approvedAt: v.status === "APPROVED" ? v.reviewedAt : null,
            trackEndsAt: v.trackEndsAt,
            rejectReason: v.rejectReason,
            deletedBy: actor,
          })),
          skipDuplicates: true,
        });
        for (const v of vids)
          await tx.viewHistory.updateMany({
            where: { videoId: v.id },
            data: { videoId: null, deletedVideoId: v.id },
          });
        await tx.repost.updateMany({
          where: { originalId: { in: vidIds } },
          data: { originalId: null },
        });
        await tx.videoStat.deleteMany({ where: { videoId: { in: vidIds } } });
        const r = await tx.video.deleteMany({ where: { id: { in: vidIds } } });
        return r.count;
      },
      { timeout: 30_000 },
    );
  }
  if (done)
    await db.auditLog.create({
      data: { actor, action: "VIDEOS_DELETED", detail: `${done} video(s) permanently deleted (money kept in VideoLedger)` },
    });
  return done;
}
