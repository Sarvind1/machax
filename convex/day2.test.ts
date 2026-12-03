// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { day2Variant, DELIVERY_WINDOW_MS, hasPendingDay2Push, OPENER_DELAY_MS, QUIET_MS } from "./lib/day2";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const uid = "alice-uid";
const username = "alice";
const token = "alice-android";
const start = Date.UTC(2026, 11, 3);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function setup() {
  const t = convexTest(schema, modules);
  await t.mutation(internal.users.upsertFromFirebase, { uid, email: "alice@example.com" });
  const newConversation = () => t.mutation(api.conversations.create, {
    username, title: "test chat", tag: "life", podFriendIds: ["reeva", "priya"],
  });
  const conversationId = await newConversation();
  const turn = async (id = conversationId, text = "REEVA, Reeva what do you reckon?") => {
    await t.mutation(internal.conversations.beginStoryTurn, { conversationId: id, username, uid, startTurns: 1 });
    await t.mutation(api.messages.send, { conversationId: id, username, from: "user", text });
  };
  const pending = () => t.run((ctx) => hasPendingDay2Push(ctx, uid));
  const pushRows = () => t.run((ctx) => ctx.db.query("day2Pushes").collect());
  const messages = (id = conversationId) => t.query(api.messages.list, { conversationId: id, username });
  const claim = () => t.mutation(internal.day2.claimDue, {});
  const prepare = (pushId: Id<"day2Pushes">) => t.mutation(internal.day2.prepareSend, {
    pushId, from: "reeva", body: "what's up 👀", openerFrom: "priya", openerVariant: "A", openerText: "random question?",
  });
  const register = () => t.mutation(internal.day2.registerToken, { uid, token });
  const ledger = () => t.run((ctx) => ctx.db.query("ledger").collect());
  const activity = () => t.run(async (ctx) => (await ctx.db.query("day2Activity").first())!);
  const reachDueTime = async () => vi.setSystemTime((await activity()).lastUserMessageAt + QUIET_MS);
  return { t, conversationId, newConversation, turn, pending, pushRows, messages, claim, prepare, register, ledger, activity, reachDueTime };
}

describe("day-2 push", () => {
  test("waits 23 hours after the latest user turn and claims only once per quiet spell", async () => {
    const { register, turn, t, claim, pushRows, newConversation, prepare, reachDueTime } = await setup();
    await register();
    await turn();
    const laterChat = await newConversation();
    vi.setSystemTime(start + 60_000);
    await turn(laterChat);
    vi.setSystemTime(start + QUIET_MS);
    expect(await claim()).toBe(0);
    await reachDueTime();
    expect(await claim()).toBe(1);
    expect(await claim()).toBe(0);
    const [first] = await pushRows();
    expect(first.conversationId).toBe(laterChat);

    // A new accepted turn cancels the old claim even if the action already started preparing.
    expect(await t.query(internal.day2.getPreparation, { pushId: first._id })).not.toBeNull();
    await turn();
    expect(await prepare(first._id)).toBeNull();
    await reachDueTime();
    expect(await claim()).toBe(1);
    expect((await pushRows()).map(({ status }) => status)).toEqual(["canceled", "queued"]);
  });

  test("adds the ping and $0.03 once, opens the original chat, and tracks the opener and first reply", async () => {
    const { t, conversationId, turn, claim, pushRows, ledger, messages, prepare, register, activity, reachDueTime } = await setup();
    await register();
    await turn();
    await reachDueTime();
    const dueAt = Date.now();
    await claim();
    const [{ _id: pushId }] = await pushRows();
    expect(await prepare(pushId)).toEqual({ token, conversationId });
    expect(await prepare(pushId)).toBeNull();
    expect(await ledger()).toMatchObject([{ kind: "day2_topup", amountMicros: 30_000 }]);
    const ping = (await messages()).at(-1)!;
    expect(ping).toMatchObject({ from: "reeva", text: "what's up 👀" });
    await t.mutation(internal.day2.finishSend, { pushId, outcome: "sent" });
    expect(await t.mutation(internal.day2.openPush, { pushId, uid: "another-user" })).toBeNull();
    expect(await t.mutation(internal.day2.openPush, { pushId, uid })).toMatchObject({
      conversationId, pingMessageId: ping._id, variant: "A", canOpen: true,
    });
    const release = () => t.mutation(internal.day2.releaseOpener, { pushId, uid });
    expect(await release()).toBe(false);
    const [{ sentAt, openedAt }] = await pushRows();
    expect(sentAt).toBeGreaterThanOrEqual(dueAt);
    expect(openedAt).toBeGreaterThanOrEqual(sentAt!);
    vi.setSystemTime(openedAt! + OPENER_DELAY_MS);
    expect(await release()).toBe(true);
    expect(await release()).toBe(false);
    expect((await messages()).at(-1)).toMatchObject({ from: "priya", text: "random question?" });
    expect((await pushRows())[0].firstUserMessageAt).toBeUndefined();
    await turn();
    const firstReply = (await activity()).lastUserMessageAt;
    vi.setSystemTime(firstReply + 1_000);
    await turn();
    expect((await pushRows())[0]).toMatchObject({
      sentAt,
      openedAt,
      openerShownAt: openedAt! + OPENER_DELAY_MS,
      firstUserMessageAt: firstReply,
    });
  });

  test("drops an invalid token and reverses an unused grant when FCM rejects a send", async () => {
    const { t, turn, register, claim, pushRows, prepare, messages, ledger, pending, reachDueTime } = await setup();
    await register();
    await turn();
    await reachDueTime();
    await claim();
    const [{ _id: pushId }] = await pushRows();
    await prepare(pushId);
    await t.mutation(internal.day2.finishSend, { pushId, outcome: "invalid_token" });
    expect(await pending()).toBe(false);
    expect(await t.run((ctx) => ctx.db.query("day2Tokens").collect())).toEqual([]);
    expect(await messages()).toMatchObject([{ from: "user" }]);
    expect((await ledger()).map(({ amountMicros }) => amountMicros)).toEqual([30_000, -30_000]);
    expect(await t.mutation(internal.day2.openPush, { uid, pushId })).toBeNull();
  });

  test("does not release the opener when a user already replied after tapping the push", async () => {
    const { t, turn, register, claim, pushRows, prepare, messages, reachDueTime, activity } = await setup();
    await register();
    await turn();
    await reachDueTime();
    await claim();
    const [{ _id: pushId }] = await pushRows();
    await prepare(pushId);
    await t.mutation(internal.day2.openPush, { uid, pushId });
    await turn();
    const { lastUserMessageAt } = await activity();
    vi.setSystemTime(lastUserMessageAt + OPENER_DELAY_MS);
    expect(await t.mutation(internal.day2.releaseOpener, { uid, pushId })).toBe(false);
    expect((await pushRows())[0].firstUserMessageAt).toBe(lastUserMessageAt);
    expect((await messages()).map(({ from }) => from)).toEqual(["user", "reeva", "user"]);
  });

  test("does not open a push if its greeting no longer exists", async () => {
    const { t, turn, register, claim, pushRows, prepare, messages, reachDueTime, pending } = await setup();
    await register();
    await turn();
    await reachDueTime();
    await claim();
    const [{ _id: pushId }] = await pushRows();
    await prepare(pushId);
    await t.mutation(internal.day2.finishSend, { pushId, outcome: "sent" });
    const ping = (await messages()).at(-1)!;
    await t.run((ctx) => ctx.db.delete(ping._id));
    expect(await pending()).toBe(false);
    expect(await t.mutation(internal.day2.openPush, { uid, pushId })).toBeNull();
  });

  test("does not suppress decision follow-ups for an unconfigured cron or an expired claim", async () => {
    const { turn, register, claim, pending, pushRows, prepare, reachDueTime } = await setup();
    await register();
    await turn();
    await reachDueTime();
    vi.stubEnv("DAY2_FIREBASE_SERVICE_ACCOUNT", "");
    expect(await pending()).toBe(false);
    vi.stubEnv("DAY2_FIREBASE_SERVICE_ACCOUNT", "configured");
    expect(await pending()).toBe(true);
    await claim();
    expect(await pending()).toBe(true);
    vi.setSystemTime(Date.now() + DELIVERY_WINDOW_MS + 1);
    expect(await pending()).toBe(false);
    const [{ _id: pushId }] = await pushRows();
    expect(await prepare(pushId)).toBeNull();
  });
});

describe("day-2 permission ask", () => {
  test("assigns permission copy separately from the opener variant", () => {
    const pairings = new Set(Array.from({ length: 100 }, (_, index) => {
      const name = `account-${index}`;
      const permission = day2Variant(name, "permission", ["P1", "P3"]);
      const opener = day2Variant(name, "opener", ["A", "B", "C", "D"]);
      return `${permission}-${opener}`;
    }));
    expect(pairings.size).toBe(8);
  });

  test("uses the top scorer after three turns and offers one retry in a later conversation", async () => {
    const { t, conversationId, newConversation, turn } = await setup();
    const offer = (id = conversationId) => t.mutation(internal.day2.offerPermission, { uid, conversationId: id, sessionStartedAt: start });
    await turn();
    await turn();
    expect(await offer()).toBeNull();
    await turn();
    const first = (await offer())!;
    expect(first.friendId).toBe("reeva");
    expect(await offer()).toEqual(first);
    const answer = (askId: string, result: "yes" | "not_now") =>
      t.mutation(internal.day2.answerPermission, { uid, askId, result });
    expect(await answer(first.askId, "yes")).toBe(true);
    expect(await answer(first.askId, "not_now")).toBe(true);
    expect(await offer()).toBeNull();

    const nextChat = await newConversation();
    await turn(nextChat);
    const retry = (await offer(nextChat))!;
    expect(retry.askId).not.toEqual(first.askId);
    expect(retry.variant).toBe(first.variant);
    expect(await answer(retry.askId, "not_now")).toBe(true);
    const thirdChat = await newConversation();
    await turn(thirdChat);
    expect(await offer(thirdChat)).toBeNull();
  });
});
