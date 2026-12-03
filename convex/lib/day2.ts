import { FRIENDS_BY_ID } from "../../src/lib/friends";
import { friendNamePattern } from "../../src/lib/speaker-selection";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

export const QUIET_MS = 23 * 60 * 60 * 1000;
export const OPENER_DELAY_MS = 4_000;
export const DELIVERY_WINDOW_MS = 15 * 60 * 1000;

type DbCtx = Pick<QueryCtx, "db">;
type ChatLine = Pick<Doc<"messages">, "from" | "text">;

export function rankDay2Friends(podFriendIds: string[], messages: ChatLine[], rng = Math.random): string[] {
  const userTexts = messages.filter((message) => message.from === "user").map((message) => message.text);
  return [...new Set(podFriendIds)]
    .filter((id) => Object.hasOwn(FRIENDS_BY_ID, id))
    .map((id) => {
      const pattern = friendNamePattern(FRIENDS_BY_ID[id].name, "gi");
      const replies = messages.filter((message) => message.from === id).length;
      const mentions = userTexts.reduce((count, text) => count + (text.match(pattern)?.length ?? 0), 0);
      return { id, score: replies + 3 * mentions, tie: rng() };
    })
    .sort((a, b) => b.score - a.score || a.tie - b.tie)
    .map(({ id }) => id);
}

export function day2Variant<T>(username: string, experiment: string, variants: readonly T[]): T {
  let hash = 2166136261;
  for (const character of `${experiment}:${username}`) {
    hash = Math.imul(hash ^ character.codePointAt(0)!, 16777619);
  }
  // Fold the upper bits in so the two experiments don't share the hash's low-bit parity.
  return variants[((hash ^ (hash >>> 16)) >>> 0) % variants.length];
}

export function getDay2Activity(ctx: DbCtx, uid: string) {
  return ctx.db.query("day2Activity").withIndex("by_uid", (q) => q.eq("uid", uid)).unique();
}

export function getDay2Token(ctx: DbCtx, uid: string) {
  return ctx.db.query("day2Tokens").withIndex("by_uid", (q) => q.eq("uid", uid)).order("desc").first();
}

export function getDay2User(ctx: DbCtx, uid: string) {
  return ctx.db.query("users").withIndex("by_firebaseUid", (q) => q.eq("firebaseUid", uid)).first();
}

export function matchesQuietSpell(activity: Doc<"day2Activity"> | null, push: Doc<"day2Pushes">) {
  return activity?.pushId === push._id && activity.lastUserMessageAt === push.lastUserMessageAt;
}

// Called at the accepted, authenticated user-turn boundary. Guest turns and
// assistant/card writes do not start a quiet spell or count toward conversion.
export async function recordDay2Activity(ctx: MutationCtx, uid: string, conversationId: Doc<"conversations">["_id"]) {
  const now = Date.now();
  const [activity, token, openedPushes] = await Promise.all([
    getDay2Activity(ctx, uid),
    getDay2Token(ctx, uid),
    ctx.db.query("day2Pushes")
      .withIndex("by_unanswered_open", (q) => q.eq("uid", uid).eq("firstUserMessageAt", undefined).gt("openedAt", undefined))
      .collect(),
  ]);
  const fields = {
    conversationId,
    lastUserMessageAt: now,
    recentUserMessageTimes: [...(activity?.recentUserMessageTimes ?? []).slice(-2), now],
    dueAt: token ? now + QUIET_MS : undefined,
    pushId: undefined,
  };
  if (activity) {
    await ctx.db.patch(activity._id, fields);
  } else {
    await ctx.db.insert("day2Activity", { uid, ...fields });
  }
  for (const push of openedPushes) {
    await ctx.db.patch(push._id, { firstUserMessageAt: now });
  }
}

export async function hasPendingDay2Push(ctx: DbCtx, uid: string) {
  const activity = await getDay2Activity(ctx, uid);
  if (!activity) return false;
  const now = Date.now();
  if (process.env.DAY2_FIREBASE_SERVICE_ACCOUNT && activity.dueAt !== undefined && activity.dueAt <= now) {
    return true;
  }
  if (!activity.pushId) return false;
  const push = await ctx.db.get(activity.pushId);
  if (!push || push.openedAt !== undefined || !matchesQuietSpell(activity, push)) return false;
  if (push.status === "queued" || push.status === "sending") {
    // A crashed action can leave the row behind. An expired claim no longer takes precedence.
    return now - (push.attemptedAt ?? push._creationTime) < DELIVERY_WINDOW_MS;
  }
  return (push.status === "sent" || push.status === "uncertain")
    && !!push.pingMessageId
    && !!await ctx.db.get(push.pingMessageId);
}
