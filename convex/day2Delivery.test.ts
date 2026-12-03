/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { exportPKCS8, generateKeyPair } from "jose";
import { afterEach, expect, it, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("preloads the original chat and sends one tap payload even if delivery is invoked again", async () => {
  const { privateKey } = await generateKeyPair("RS256", { extractable: true });
  vi.stubEnv("DAY2_FIREBASE_SERVICE_ACCOUNT", JSON.stringify({
    project_id: "test-project",
    client_email: "sender@test-project.iam.gserviceaccount.com",
    private_key: await exportPKCS8(privateKey),
  }));
  const t = convexTest(schema, import.meta.glob("./**/*.ts"));
  const { pushId, conversationId } = await t.run(async ({ db }) => {
    const now = Date.now();
    const lastUserMessageAt = now - 23 * 60 * 60 * 1000;
    await db.insert("users", { username: "alice", password: "", firebaseUid: "u1", createdAt: now });
    const conversationId = await db.insert("conversations", {
      title: "Test chat", tag: "work", podFriendIds: ["reeva"], username: "alice", createdAt: lastUserMessageAt,
    });
    await db.insert("messages", { conversationId, from: "user", text: "Hi Reeva", timestamp: lastUserMessageAt });
    await db.insert("day2Tokens", { uid: "u1", token: "test-device", updatedAt: now });
    const pushId = await db.insert("day2Pushes", {
      uid: "u1", conversationId, lastUserMessageAt, status: "queued",
    });
    await db.insert("day2Activity", {
      uid: "u1", conversationId, lastUserMessageAt, recentUserMessageTimes: [lastUserMessageAt], pushId,
    });
    return { pushId, conversationId };
  });

  const fetchFake = vi.fn(async (url: string, options: RequestInit) => {
    if (url === "https://oauth2.googleapis.com/token") {
      return Response.json({ access_token: "test-oauth", expires_in: 3600 });
    }
    expect(url).toBe("https://fcm.googleapis.com/v1/projects/test-project/messages:send");
    expect(options.headers).toMatchObject({ Authorization: "Bearer test-oauth" });
    expect(JSON.parse(String(options.body))).toMatchObject({ message: {
      token: "test-device",
      notification: { title: "Reeva", body: "what's up 👀" },
      data: { kind: "day2", pushId, conversationId },
    } });
    const push = await t.run(({ db }) => db.get(pushId));
    expect(push?.status).toBe("sending");
    expect(push?.pingMessageId).toBeTruthy();
    return Response.json({ name: "test-fcm-message" });
  });
  vi.stubGlobal("fetch", fetchFake);

  await t.action(internal.day2Delivery.deliver, { pushId });
  await t.action(internal.day2Delivery.deliver, { pushId });
  expect(fetchFake).toHaveBeenCalledTimes(2);
  expect(await t.run(({ db }) => db.get(pushId))).toMatchObject({ status: "sent", sentAt: expect.any(Number) });
});
