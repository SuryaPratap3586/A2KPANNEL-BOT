import { Telegraf, Markup } from "telegraf";
import { db } from "../src/lib/db";
import {
  registerBlogger,
  setLang,
  submitVideoByUsername,
} from "../src/lib/services";
import { detectPlatform, isBloggerPlatform } from "../src/lib/platforms";
import { Key, Lang, tr } from "../src/lib/i18n";
import { istDateTime, trackState } from "../src/lib/week";
import {
  background,
  privateOnly,
  quiet,
  rateLimit,
  safeReply,
  timing,
  tgAgent,
  WEBAPP_URL,
  withTimeout,
  MAINTENANCE,
  once,
} from "./common";

// Blogger bot: /start registers the blogger. Everything else is in the Mini App.
const menu = (l: Lang) =>
  Markup.inlineKeyboard([
    ...(WEBAPP_URL
      ? [[Markup.button.webApp(tr(l, "openApp"), WEBAPP_URL)]]
      : []),
    [Markup.button.callback(tr(l, "myVideos"), "myvideos")],
    [Markup.button.callback(tr(l, "language"), "lang")],
  ]);

/** Last 10 videos as a timeline (IST): 🟠 submitted, 🟢 approved, 🔵 7 days end (✅ once ended). Only these three dates are shown. */
async function videoTimeline(bloggerId: string, l: Lang) {
  const vids = await db.video.findMany({
    where: { bloggerId, deletedAt: null },
    orderBy: { createdAt: "desc" },
    take: 10,
  });
  if (!vids.length) return tr(l, "noVideos");
  const now = new Date();
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return vids
    .map((v) => {
      const st = trackState(v, now);
      const approved = v.status === "APPROVED";
      const lines = [
        `<b>${v.platform}</b> · ${tr(l, ("ts_" + st) as Key)}`,
        esc(v.url),
        `🟠 <b>${tr(l, "tlSubmitted")}:</b> ${istDateTime(v.createdAt)}`,
      ];
      if (v.status !== "REJECTED")
        lines.push(
          approved && v.reviewedAt
            ? `🟢 <b>${tr(l, "tlApproved")}:</b> ${istDateTime(v.reviewedAt)}`
            : `⚪ <i>${tr(l, "tlWaiting")}</i>`,
        );
      if (approved)
        lines.push(
          st === "COMPLETED"
            ? `✅ <b>${tr(l, "tlEnded")}:</b> ${istDateTime(v.trackEndsAt)}`
            : `🔵 <b>${tr(l, "tlEnds")}:</b> ${istDateTime(v.trackEndsAt)}`,
        );
      if (v.rejectReason) lines.push(`❌ ${esc(v.rejectReason)}`);
      return lines.join("\n");
    })
    .join("\n\n");
}

const safe = (fn: (ctx: any) => Promise<unknown>) => async (ctx: any) => {
  quiet(() => ctx.callbackQuery && ctx.answerCbQuery()); // the button stops spinning at once (only buttons can be answered: for a normal message this call throws)
  quiet(() => ctx.sendChatAction("typing")); // "typing..." shows instantly while the work is done
  try {
    await withTimeout(fn(ctx));
  } catch (e: any) {
    console.error(
      "blogger bot action failed:",
      e?.description ?? e?.code ?? e?.name ?? "error",
    );
    ctx.reply(MAINTENANCE).catch(() => {});
  }
};

// Telegram ids of agents (cached for a minute): an agent account must not be used as a blogger
const agentCache = new Map<number, { agent: boolean; lang: Lang; t: number }>();

export function bloggerBot(token: string) {
  const bot = new Telegraf(token, { telegram: { agent: tgAgent } });
  bot.use(once(), background, timing, privateOnly, rateLimit, safeReply);

  bot.use(async (ctx, next) => {
    const id = ctx.from?.id;
    if (!id) return next();
    let c = agentCache.get(id);
    if (!c || Date.now() - c.t > 60_000) {
      const a = await db.agent.findFirst({
        where: { telegramId: BigInt(id) },
        select: { lang: true },
      });
      c = { agent: !!a, lang: (a?.lang ?? "EN") as Lang, t: Date.now() };
      agentCache.set(id, c);
    }
    if (!c.agent) return next();
    if (ctx.callbackQuery)
      ctx
        .answerCbQuery(tr(c.lang, "accessDenied"), { show_alert: true })
        .catch(() => {});
    else await ctx.reply(tr(c.lang, "accessDenied"));
  });

  bot.start(
    safe(async (ctx) => {
      const code =
        (ctx.message?.text?.split(/\s+/)[1] ?? ctx.payload ?? "").trim() ||
        undefined; // the agent link code: /start <code>
      const r = await registerBlogger(ctx.from, code);
      console.log(
        `start: code=${code ? "yes" : "no"} result=${r.status} newBlogger=${r.created} agent=${r.agentName ?? (r.blogger.agentId ? "already set" : "none")}`,
      ); // no secrets: shows whether the agent link worked
      const l = r.blogger.lang;
      if (r.blogger.status !== "ACTIVE") return ctx.reply(tr(l, "suspended"));
      let msg = r.created ? tr(l, "registered") : tr(l, "welcomeBack");
      if (r.status === "ALREADY") msg = tr(l, "alreadyAssigned");
      if (r.status === "BADLINK") msg += "\n" + tr(l, "badLink");
      if (r.agentName) msg += "\n" + tr(l, "underAgent", { name: r.agentName });
      await ctx.reply(msg, menu(l));
    }),
  );

  bot.action(
    "lang",
    safe(async (ctx) => {
      const b = await db.blogger.findUnique({
        where: { telegramId: BigInt(ctx.from.id) },
      });
      if (!b) return;
      await ctx.reply(
        tr(b.lang, "chooseLang"),
        Markup.inlineKeyboard([
          [
            Markup.button.callback("English", "setlang:EN"),
            Markup.button.callback("हिंदी", "setlang:HI"),
          ],
        ]),
      );
    }),
  );
  bot.action(
    "myvideos",
    safe(async (ctx) => {
      const b = await db.blogger.findUnique({
        where: { telegramId: BigInt(ctx.from.id) },
      });
      if (!b) return;
      if (b.status !== "ACTIVE") return ctx.reply(tr(b.lang, "suspended"));
      await ctx.reply(await videoTimeline(b.id, b.lang), {
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        ...menu(b.lang),
      });
    }),
  );
  bot.action(
    /^setlang:(EN|HI)$/,
    safe(async (ctx) => {
      const b = await db.blogger.findUnique({
        where: { telegramId: BigInt(ctx.from.id) },
      });
      if (!b) return;
      const l = ctx.match[1] as Lang;
      await setLang({ bloggerId: b.id }, l);
      await ctx.reply(tr(l, "langSet"), menu(l));
    }),
  );

  // A blogger can also send "<video link> @username" in the chat to submit it (same rules as the app: Instagram / YouTube / Moj / Facebook,
  // link AND username required, username = an approved account, Mon-Fri, no duplicates)
  bot.on(
    "text",
    safe(async (ctx) => {
      const { blogger } = await registerBlogger(ctx.from);
      const l = blogger.lang;
      if (blogger.status !== "ACTIVE") return ctx.reply(tr(l, "suspended"));
      const m = ctx.message.text.match(/https?:\/\/\S+/i);
      if (!m) return ctx.reply(tr(l, "pasteLink"), menu(l));
      const platform = detectPlatform(m[0]);
      if (!platform) return ctx.reply("❌ " + tr(l, "e_badUrl"));
      if (!isBloggerPlatform(platform))
        return ctx.reply("❌ " + tr(l, "e_platform"));
      const u = ctx.message.text.replace(m[0], " ").match(/@([\w.-]{2,50})/); // the username, written next to the link
      if (!u) return ctx.reply("❌ " + tr(l, "botNeedUser"));
      const r = await submitVideoByUsername(
        blogger.id,
        platform,
        u[1],
        m[0],
        "BOT",
      );
      if ("error" in r) return ctx.reply("❌ " + tr(l, r.error));
      await ctx.reply(
        "✅ " + tr(l, r.unverified ? "unverifiedNote" : "submitted"),
        menu(l),
      );
    }),
  );

  bot.on(
    "message",
    safe(async (ctx) => {
      // anything else -> point to the app
      const b = await db.blogger.findUnique({
        where: { telegramId: BigInt(ctx.from.id) },
      });
      await ctx.reply(tr(b?.lang ?? "EN", "pasteLink"), menu(b?.lang ?? "EN"));
    }),
  );

  // any error a handler did not catch (e.g. database down in a middleware): friendly message, details in the log only
  bot.catch((e: any, ctx: any) => {
    console.error("blogger bot error:", e?.description ?? e?.code ?? e?.name ?? "error");
    if (ctx?.chat?.type === "private") ctx.reply(MAINTENANCE).catch(() => {});
  });
  return bot;
}
