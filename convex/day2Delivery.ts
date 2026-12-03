"use node";

import { importPKCS8, SignJWT } from "jose";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { rankDay2Friends } from "./lib/day2";
import { FRIENDS_BY_ID } from "../src/lib/friends";
import { classifyByRules } from "../src/lib/intent";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const FCM_REQUEST_TIMEOUT_MS = 10_000;

const OPENERS = {
  english: {
    A: [
      "ok random q — best thing that happened to you this week?",
      "what's one song you've had on repeat lately?",
      "what's the funniest thing you've seen today?",
      "random question: what food could you eat every day?",
    ],
    C: [
      "settle this for us: chai or coffee at 2am",
      "quick vote: plan the trip or just show up and see what happens?",
      "which is better, rainy mornings or rainy nights?",
      "important group vote: rewatch an old favourite or try something new?",
    ],
  },
  hinglish: {
    A: [
      "ek random sawaal — iss hafte sabse achhi cheez kya hui?",
      "aajkal kaunsa gaana repeat pe chal raha hai?",
      "aaj sabse funny cheez kya dekhi?",
      "kaunsa khaana roz kha sakte ho?",
    ],
    C: [
      "ek debate settle karo: raat ke do baje chai ya coffee?",
      "trip ka plan banayein ya bas pahunch ke dekhein?",
      "baarish kab best lagti hai, subah ya raat ko?",
      "jaldi vote do: favourite film phir se ya kuch naya?",
    ],
  },
};

function fixedOpener(language: keyof typeof OPENERS, variant: "A" | "C", used: string[]) {
  const lines = OPENERS[language][variant];
  const unused = lines.filter((line) => !used.includes(line));
  if (unused.length) return unused[Math.floor(Math.random() * unused.length)];
  // With recurring pushes and a finite list, start another rotation at the least recently used line.
  return lines.reduce((oldest, line) => used.lastIndexOf(line) < used.lastIndexOf(oldest) ? line : oldest);
}

type ServiceAccount = { project_id: string; client_email: string; private_key: string };
type Credentials = { accessToken: string; projectId: string; expiresAt: number };

let cachedCredentials: Promise<Credentials> | undefined;

async function requestCredentials(): Promise<Credentials> {
  const account = JSON.parse(process.env.DAY2_FIREBASE_SERVICE_ACCOUNT ?? "{}") as Partial<ServiceAccount>;
  if (!account.project_id || !account.client_email || !account.private_key) {
    throw new Error("Day-2 Firebase service account is incomplete");
  }
  const key = await importPKCS8(account.private_key, "RS256");
  const assertion = await new SignJWT({ scope: FCM_SCOPE })
    .setProtectedHeader({ alg: "RS256" })
    .setIssuer(account.client_email)
    .setAudience(TOKEN_URL)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(key);
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    signal: AbortSignal.timeout(FCM_REQUEST_TIMEOUT_MS),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`Day-2 OAuth rejected credentials (${response.status})`);
  const { access_token, expires_in } = await response.json() as { access_token?: string; expires_in?: number };
  if (!access_token || typeof expires_in !== "number") throw new Error("Invalid day-2 OAuth response");
  return {
    accessToken: access_token,
    projectId: account.project_id,
    expiresAt: Date.now() + Math.max(0, expires_in - 60) * 1000,
  };
}

async function credentials() {
  if (cachedCredentials) {
    const cached = await cachedCredentials;
    if (cached.expiresAt > Date.now()) return cached;
  }
  cachedCredentials = requestCredentials().catch((error: unknown) => {
    cachedCredentials = undefined;
    throw error;
  });
  return cachedCredentials;
}

async function generateOpener(variant: "B" | "D", from: string, transcript: string, userText: string) {
  const origin = process.env.DAY2_OPENER_ORIGIN;
  const secret = process.env.DAY2_OPENER_SECRET;
  if (!origin || !secret) return null;
  try {
    const response = await fetch(new URL("/api/day2-push/generate-opener", origin), {
      method: "POST",
      headers: { "Authorization": `Bearer ${secret}`, "Content-Type": "application/json" },
      body: JSON.stringify({ variant, from, transcript, userText }),
      signal: AbortSignal.timeout(25_000),
      redirect: "error",
    });
    if (!response.ok) {
      console.warn("Day-2 opener request failed", response.status);
      return null;
    }
    const { text } = await response.json() as { text?: string | null };
    return typeof text === "string" && text.trim() && text.length <= 200 ? text : null;
  } catch (error) {
    console.warn("Day-2 opener request failed", error instanceof Error ? error.name : "unknown error");
    return null;
  }
}

type Outcome = "sent" | "failed" | "invalid_token" | "uncertain";

async function sendPush(
  auth: Credentials, token: string, title: string, body: string, pushId: string, conversationId: string,
): Promise<Outcome> {
  let response: Response;
  try {
    response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(auth.projectId)}/messages:send`, {
      method: "POST",
      headers: { "Authorization": `Bearer ${auth.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: {
          token,
          notification: { title, body },
          data: { kind: "day2", pushId, conversationId },
          android: {
            priority: "HIGH",
            ttl: "86400s",
            collapse_key: "day2",
            notification: { channel_id: "day2", tag: "day2" },
          },
        },
      }),
      signal: AbortSignal.timeout(FCM_REQUEST_TIMEOUT_MS),
      redirect: "error",
    });
  } catch (error) {
    console.warn("Day-2 delivery response unknown", error instanceof Error ? error.name : "unknown error");
    return "uncertain";
  }

  if (response.ok) return "sent";
  // An ambiguous response may follow a successful send. Never issue a second request for this spell.
  if (response.status >= 500 || response.status === 408) return "uncertain";
  const failure = await response.json().catch(() => null) as {
    error?: { details?: Array<{ errorCode?: string }> };
  } | null;
  if (failure?.error?.details?.some((detail) => detail.errorCode === "UNREGISTERED")) return "invalid_token";
  if (response.status === 401) cachedCredentials = undefined;
  console.warn("FCM rejected day-2 push", response.status);
  return "failed";
}

export const dispatch = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    if (!process.env.DAY2_FIREBASE_SERVICE_ACCOUNT) return;
    // Validate credentials before consuming any due spells.
    await credentials();
    await ctx.runMutation(internal.day2.claimDue, {});
  },
});

export const deliver = internalAction({
  args: { pushId: v.id("day2Pushes") },
  handler: async (ctx, { pushId }): Promise<void> => {
    const preparation = await ctx.runQuery(internal.day2.getPreparation, { pushId });
    if (!preparation) {
      await ctx.runMutation(internal.day2.finishSend, { pushId, outcome: "failed" });
      return;
    }
    const { messages, podFriendIds, usedOpeners, variant } = preparation;
    const [from, openerFrom = from] = rankDay2Friends(podFriendIds, messages);
    const friend = FRIENDS_BY_ID[from];
    if (!friend) {
      await ctx.runMutation(internal.day2.finishSend, { pushId, outcome: "failed" });
      return;
    }

    let auth: Credentials;
    try {
      auth = await credentials();
    } catch (error) {
      console.error("Day-2 Firebase authorization failed", error instanceof Error ? error.name : "unknown error");
      await ctx.runMutation(internal.day2.finishSend, { pushId, outcome: "failed" });
      return;
    }

    const userMessages = messages.filter((message) => message.from === "user");
    const userText = userMessages.map((message) => message.text).join("\n");
    const language = classifyByRules(userText).language.startsWith("Hinglish") ? "hinglish" : "english";
    const body = language === "hinglish" ? "kya chal raha hai 👀" : "what's up 👀";
    let openerText: string | null = null;
    if ((variant === "B" || variant === "D") && userMessages.length >= 3) {
      const transcript = messages.slice(-24).map(({ from, text }) =>
        `[${from === "user" ? "User" : FRIENDS_BY_ID[from]?.name ?? "Friend"}] ${text.slice(0, 750)}`,
      ).join("\n");
      openerText = await generateOpener(variant, openerFrom, transcript, userText.slice(-20_000));
    }
    // Record the opener actually sent, so B/D fallbacks count as A in the test.
    const openerVariant = openerText === null && variant !== "C" ? "A" : variant;
    openerText ??= fixedOpener(language, variant === "C" ? "C" : "A", usedOpeners);

    const prepared = await ctx.runMutation(internal.day2.prepareSend, {
      pushId, from, body, openerFrom, openerVariant, openerText,
    });
    if (!prepared) return;
    const outcome = await sendPush(auth, prepared.token, friend.name, body, pushId, prepared.conversationId);
    await ctx.runMutation(internal.day2.finishSend, { pushId, outcome });
  },
});
