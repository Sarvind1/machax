import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { applyOnce, ensureRow, IN_FLIGHT_STALE_MS } from "./credits";
import {
  day2Variant,
  DELIVERY_WINDOW_MS,
  getDay2Activity,
  getDay2Token,
  getDay2User,
  matchesQuietSpell,
  OPENER_DELAY_MS,
  QUIET_MS,
  rankDay2Friends,
} from "./lib/day2";
import { day2OpenerVariant, day2PermissionResult } from "./schema";

const TOPUP_MICROS = 30_000;
const CLAIM_BATCH_SIZE = 100;

function conversationMessages(ctx: Pick<QueryCtx, "db">, conversationId: Id<"conversations">) {
  return ctx.db.query("messages").withIndex("by_conversation", (q) => q.eq("conversationId", conversationId));
}

export const registerToken = internalMutation({
  args: { uid: v.string(), token: v.string() },
  handler: async (ctx, { uid, token }) => {
    if (!await getDay2User(ctx, uid)) return false;
    const existing = await ctx.db.query("day2Tokens").withIndex("by_token", (q) => q.eq("token", token)).unique();
    const updatedAt = Date.now();
    if (existing) {
      if (existing.uid !== uid) {
        // An installation may sign out and back in as another account.
        await ctx.db.delete(existing._id);
        const previousActivity = await getDay2Activity(ctx, existing.uid);
        if (previousActivity && !await getDay2Token(ctx, existing.uid)) {
          await ctx.db.patch(previousActivity._id, { dueAt: undefined });
        }
        await ctx.db.insert("day2Tokens", { uid, token, updatedAt });
      } else {
        await ctx.db.patch(existing._id, { updatedAt });
      }
    } else {
      await ctx.db.insert("day2Tokens", { uid, token, updatedAt });
    }
    const activity = await getDay2Activity(ctx, uid);
    if (activity && activity.pushId === undefined && activity.dueAt === undefined) {
      // Never schedule in the past: a stale quiet spell would push while they're in the app.
      await ctx.db.patch(activity._id, { dueAt: Math.max(activity.lastUserMessageAt, updatedAt) + QUIET_MS });
    }
    return true;
  },
});

export const unregisterToken = internalMutation({
  args: { uid: v.string(), token: v.string() },
  handler: async (ctx, { uid, token }) => {
    const existing = await ctx.db.query("day2Tokens").withIndex("by_token", (q) => q.eq("token", token)).unique();
    if (existing?.uid !== uid) return false;
    await ctx.db.delete(existing._id);
    if (!await getDay2Token(ctx, uid)) {
      const activity = await getDay2Activity(ctx, uid);
      if (activity) await ctx.db.patch(activity._id, { dueAt: undefined });
    }
    return true;
  },
});

export const offerPermission = internalMutation({
  args: { uid: v.string(), conversationId: v.string(), sessionStartedAt: v.optional(v.number()) },
  handler: async (ctx, { uid, conversationId, sessionStartedAt }) => {
    const id = ctx.db.normalizeId("conversations", conversationId);
    if (!id) return null;
    const [user, conversation, activity, asks, token] = await Promise.all([
      getDay2User(ctx, uid),
      ctx.db.get(id),
      getDay2Activity(ctx, uid),
      ctx.db.query("day2PermissionAsks").withIndex("by_uid", (q) => q.eq("uid", uid)).order("desc").take(2),
      getDay2Token(ctx, uid),
    ]);
    if (!user || conversation?.username !== user.username || activity?.conversationId !== id || token) return null;

    const latest = asks[0];
    if (latest?.result === "system_deny" || latest?.result === "system_allow") return null;
    if (latest && latest.result !== "not_now") {
      return latest.conversationId === id
        ? { askId: latest._id, variant: latest.variant, friendId: latest.friendId }
        : null;
    }
    if (latest && (asks.length >= 2 || latest.conversationId === id)) return null;
    if (!latest && activity.recentUserMessageTimes.filter((time) => time >= (sessionStartedAt ?? 0)).length < 3) {
      return null;
    }

    const messages = await conversationMessages(ctx, id).collect();
    const [friendId] = rankDay2Friends(conversation.podFriendIds, messages);
    if (!friendId) return null;
    const variant = day2Variant(user.username, "permission", ["P1", "P3"] as const);
    const askId = await ctx.db.insert("day2PermissionAsks", { uid, conversationId: id, variant, friendId, shownAt: Date.now() });
    return { askId, variant, friendId };
  },
});

export const answerPermission = internalMutation({
  args: { uid: v.string(), askId: v.string(), result: day2PermissionResult },
  handler: async (ctx, { uid, askId, result }) => {
    const id = ctx.db.normalizeId("day2PermissionAsks", askId);
    const ask = id ? await ctx.db.get(id) : null;
    if (!ask || ask.uid !== uid) return false;
    if (ask.result === result) return true;
    if (ask.result !== undefined && ask.result !== "yes") return false;
    const systemResult = result === "system_allow" || result === "system_deny";
    if (systemResult && ask.result !== "yes") return false;

    const now = Date.now();
    await ctx.db.patch(ask._id, { result, answeredAt: now, ...(result === "yes" ? { yesAt: now } : {}) });
    return true;
  },
});

export const claimDue = internalMutation({
  args: {},
  handler: async (ctx): Promise<number> => {
    const due = await ctx.db.query("day2Activity")
      .withIndex("by_due", (q) => q.gt("dueAt", undefined).lte("dueAt", Date.now()))
      .take(CLAIM_BATCH_SIZE);
    let claimed = 0;
    for (const activity of due) {
      await ctx.db.patch(activity._id, { dueAt: undefined });
      if (activity.pushId || !await getDay2Token(ctx, activity.uid)) continue;
      const pushId = await ctx.db.insert("day2Pushes", {
        uid: activity.uid,
        conversationId: activity.conversationId,
        lastUserMessageAt: activity.lastUserMessageAt,
        status: "queued",
      });
      await ctx.db.patch(activity._id, { pushId });
      await ctx.scheduler.runAfter(0, internal.day2Delivery.deliver, { pushId });
      claimed++;
    }
    if (due.length === CLAIM_BATCH_SIZE) await ctx.scheduler.runAfter(0, internal.day2.claimDue, {});
    return claimed;
  },
});

export const getPreparation = internalQuery({
  args: { pushId: v.id("day2Pushes") },
  handler: async (ctx, { pushId }) => {
    const push = await ctx.db.get(pushId);
    if (push?.status !== "queued" || Date.now() - push._creationTime >= DELIVERY_WINDOW_MS) return null;
    const [activity, conversation, user, token] = await Promise.all([
      getDay2Activity(ctx, push.uid),
      ctx.db.get(push.conversationId),
      getDay2User(ctx, push.uid),
      getDay2Token(ctx, push.uid),
    ]);
    if (!matchesQuietSpell(activity, push) || !user || conversation?.username !== user.username || !token) return null;

    const [messages, pastPushes] = await Promise.all([
      conversationMessages(ctx, conversation._id).collect(),
      ctx.db.query("day2Pushes").withIndex("by_uid", (q) => q.eq("uid", push.uid)).collect(),
    ]);
    if (!messages.some(({ from }) => from === "user")) return null;
    return {
      podFriendIds: conversation.podFriendIds,
      messages: messages.filter(({ from }) => !from.startsWith("card:")).map(({ from, text }) => ({ from, text })),
      usedOpeners: pastPushes.flatMap((past) => past.openerText && past.status !== "failed" ? [past.openerText] : []),
      variant: day2Variant(user.username, "opener", ["A", "B", "C", "D"] as const),
    };
  },
});

export const prepareSend = internalMutation({
  args: {
    pushId: v.id("day2Pushes"),
    from: v.string(),
    body: v.string(),
    openerFrom: v.string(),
    openerVariant: day2OpenerVariant,
    openerText: v.string(),
  },
  handler: async (ctx, { pushId, from, body, openerFrom, openerVariant, openerText }) => {
    const push = await ctx.db.get(pushId);
    if (push?.status !== "queued") return null;
    const [activity, conversation, user, token] = await Promise.all([
      getDay2Activity(ctx, push.uid),
      ctx.db.get(push.conversationId),
      getDay2User(ctx, push.uid),
      getDay2Token(ctx, push.uid),
    ]);
    if (Date.now() - push._creationTime >= DELIVERY_WINDOW_MS || !matchesQuietSpell(activity, push)
      || !user || conversation?.username !== user.username || !token
      || ![from, openerFrom].every((id) => conversation.podFriendIds.includes(id))) {
      await ctx.db.patch(pushId, { status: "canceled" });
      return null;
    }

    const now = Date.now();
    const pingMessageId = await ctx.db.insert("messages", {
      conversationId: conversation._id, from, text: body, timestamp: now,
    });
    const credits = await ensureRow(ctx, push.uid, user.username, null);
    if (credits.balanceMicros < TOPUP_MICROS) {
      await applyOnce(ctx, { uid: push.uid, amountMicros: TOPUP_MICROS, ref: `day2:${pushId}` }, "day2_topup");
    }

    await ctx.db.patch(pushId, {
      status: "sending", attemptedAt: now, tokenId: token._id, tokenUpdatedAt: token.updatedAt,
      pingFriendId: from, pingMessageId, openerFriendId: openerFrom, openerVariant, openerText,
    });
    return { token: token.token, conversationId: conversation._id };
  },
});

export const finishSend = internalMutation({
  args: {
    pushId: v.id("day2Pushes"),
    outcome: v.union(v.literal("sent"), v.literal("invalid_token"), v.literal("failed"), v.literal("uncertain")),
  },
  handler: async (ctx, { pushId, outcome }) => {
    const push = await ctx.db.get(pushId);
    if (!push) return;
    if (push.status === "queued" && outcome === "failed") {
      await ctx.db.patch(pushId, { status: "failed" });
      return;
    }
    if (push.status !== "sending") return;
    if (outcome === "sent") {
      await ctx.db.patch(pushId, { status: "sent", sentAt: Date.now() });
      return;
    }
    if (outcome === "uncertain") {
      await ctx.db.patch(pushId, { status: "uncertain" });
      return;
    }
    if (outcome === "invalid_token" && push.tokenId) {
      const token = await ctx.db.get(push.tokenId);
      if (token?.uid === push.uid && token.updatedAt === push.tokenUpdatedAt) await ctx.db.delete(push.tokenId);
    }

    const activity = await getDay2Activity(ctx, push.uid);
    if (outcome === "invalid_token" && activity?.dueAt !== undefined && !await getDay2Token(ctx, push.uid)) {
      await ctx.db.patch(activity._id, { dueAt: undefined });
    }
    // The user may have observed the in-chat ping and spent the grant while
    // delivery was in flight. Preserve the chat and grant for a resumed spell.
    if (matchesQuietSpell(activity, push)) {
      if (push.pingMessageId) await ctx.db.delete(push.pingMessageId);
      const grant = await ctx.db.query("ledger").withIndex("by_ref", (q) => q.eq("ref", `day2:${pushId}`)).first();
      const credits = await ctx.db.query("credits").withIndex("by_uid", (q) => q.eq("uid", push.uid)).unique();
      if (grant && credits && (credits.inFlightSince === undefined || Date.now() - credits.inFlightSince >= IN_FLIGHT_STALE_MS)) {
        await applyOnce(ctx, { uid: push.uid, amountMicros: -grant.amountMicros, ref: `day2:rejected:${pushId}` }, "adjust");
      }
    }
    await ctx.db.patch(pushId, { status: "failed" });
  },
});

export const openPush = internalMutation({
  args: { uid: v.string(), pushId: v.string() },
  handler: async (ctx, { uid, pushId }) => {
    const id = ctx.db.normalizeId("day2Pushes", pushId);
    const push = id ? await ctx.db.get(id) : null;
    if (push?.uid !== uid || !push.pingMessageId || !push.openerVariant
      || !["sending", "uncertain", "sent"].includes(push.status)) return null;
    const [conversation, activity, ping] = await Promise.all([
      ctx.db.get(push.conversationId),
      getDay2Activity(ctx, uid),
      ctx.db.get(push.pingMessageId),
    ]);
    if (!conversation || ping?.conversationId !== conversation._id) return null;
    const now = Date.now();
    const firstOpen = push.openedAt === undefined;
    if (firstOpen) {
      await ctx.db.patch(push._id, {
        status: "sent",
        sentAt: push.sentAt ?? push.attemptedAt ?? now,
        openedAt: now,
      });
    }
    return {
      conversationId: conversation._id,
      podFriendIds: conversation.podFriendIds,
      tag: conversation.tag,
      pingMessageId: push.pingMessageId,
      variant: push.openerVariant,
      canOpen: firstOpen && matchesQuietSpell(activity, push),
    };
  },
});

export const releaseOpener = internalMutation({
  args: { uid: v.string(), pushId: v.string() },
  handler: async (ctx, { uid, pushId }) => {
    const id = ctx.db.normalizeId("day2Pushes", pushId);
    const push = id ? await ctx.db.get(id) : null;
    const now = Date.now();
    if (push?.uid !== uid || push.status !== "sent" || push.openedAt === undefined || now - push.openedAt < OPENER_DELAY_MS
      || push.openerShownAt !== undefined || push.firstUserMessageAt !== undefined
      || !push.openerFriendId || !push.openerText) return false;
    const activity = await getDay2Activity(ctx, uid);
    if (!matchesQuietSpell(activity, push) || !await ctx.db.get(push.conversationId)) return false;

    await ctx.db.insert("messages", {
      conversationId: push.conversationId, from: push.openerFriendId, text: push.openerText, timestamp: now,
    });
    await ctx.db.patch(push._id, { openerShownAt: now });
    return true;
  },
});
