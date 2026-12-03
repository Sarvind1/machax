import { useCallback, useEffect, useRef, useState } from "react";
import { App } from "@capacitor/app";
import type { PermissionState } from "@capacitor/core";
import { logEvent } from "@/lib/analytics";
import { day2Request, type PermissionAsk, type PermissionResult } from "@/lib/day2-push-client";
import {
  ANDROID_PUSH_TOKEN_KEY,
  getAndroidPushPermission,
  getAndroidPushToken,
  isAndroidPushAvailable,
  listenForAndroidPushToken,
  requestAndroidPushPermission,
} from "@/lib/push-native";
import { getStoredUser, setStoredUser } from "@/lib/stored-user";

type ChatAsk = PermissionAsk & { conversationId: string };
type PendingSystemResult = Pick<PermissionAsk, "askId" | "variant"> & {
  result: "system_allow" | "system_deny";
};

async function recordPermissionResult(
  askId: string, variant: PermissionAsk["variant"], result: PermissionResult, signal?: AbortSignal,
) {
  await day2Request("permission-result", { askId, result }, signal);
  logEvent("day2_permission_result", { variant, result });
}

function systemResultKey(uid: string) {
  return `machax-day2-permission-result:${uid}`;
}

export function useDay2Permission({
  username,
  conversationId,
  latestUserMessageAt,
  isLoading,
}: {
  username: string | null;
  conversationId: string | null;
  latestUserMessageAt: number | undefined;
  isLoading: boolean;
}) {
  const [permission, setPermission] = useState<PermissionState | null>(null);
  const [ask, setAsk] = useState<ChatAsk | null>(null);
  const [answering, setAnswering] = useState(false);
  const [answerError, setAnswerError] = useState(false);
  const answeringRef = useRef(false);
  const sessionStartedAtRef = useRef<number | undefined>(undefined);
  const refreshRegistrationRef = useRef<() => void>(() => {});
  const shownAsksRef = useRef(new Set<string>());
  const answeredChatsRef = useRef(new Set<string>());

  useEffect(() => {
    if (!username || !isAndroidPushAvailable()) return;
    const user = getStoredUser();
    if (!user || user.username !== username) return;
    const signedInAt = user.signedInAt ?? Date.now();
    sessionStartedAtRef.current = signedInAt;
    // Existing Android sign-ins start counting when they first open 1.10.
    if (user.signedInAt === undefined) setStoredUser({ ...user, signedInAt });

    const controller = new AbortController();
    let syncing = Promise.resolve();
    const sync = (rotatedToken?: string) => {
      syncing = syncing.then(async () => {
        if (controller.signal.aborted || getStoredUser()?.uid !== user.uid) return;
        const status = await getAndroidPushPermission();
        if (controller.signal.aborted) return;
        const pendingText = localStorage.getItem(systemResultKey(user.uid));
        const pending = pendingText ? JSON.parse(pendingText) as PendingSystemResult : null;
        setPermission(pending?.result === "system_deny" && status !== "granted" ? "denied" : status);
        if (pending) {
          await recordPermissionResult(pending.askId, pending.variant, pending.result, controller.signal);
          localStorage.removeItem(systemResultKey(user.uid));
        }

        if (controller.signal.aborted) return;
        const previousToken = localStorage.getItem(ANDROID_PUSH_TOKEN_KEY);
        if (status !== "granted") {
          if (previousToken) {
            await day2Request("disable", { token: previousToken }, controller.signal);
            if (!controller.signal.aborted) localStorage.removeItem(ANDROID_PUSH_TOKEN_KEY);
          }
          return;
        }

        const token = rotatedToken ?? await getAndroidPushToken();
        if (!token || controller.signal.aborted || getStoredUser()?.uid !== user.uid) return;
        // Sign-out can invalidate this token even when the request is in flight.
        localStorage.setItem(ANDROID_PUSH_TOKEN_KEY, token);
        await day2Request("register", { token }, controller.signal);
        if (previousToken && previousToken !== token) {
          await day2Request("disable", { token: previousToken }, controller.signal);
        }
      }).catch((error) => {
        if (!controller.signal.aborted) console.warn("Could not sync Android notifications:", error);
      });
    };

    refreshRegistrationRef.current = sync;
    const stopTokens = listenForAndroidPushToken(sync);
    const appState = App.addListener("appStateChange", ({ isActive }) => {
      if (isActive) sync();
    });
    sync();
    return () => {
      controller.abort();
      refreshRegistrationRef.current = () => {};
      stopTokens();
      void appState.then((handle) => handle.remove()).catch(() => {});
    };
  }, [username]);

  const visibleAsk = ask?.conversationId === conversationId
    && (permission === "prompt" || permission === "prompt-with-rationale") ? ask : null;

  useEffect(() => {
    if (!username || !conversationId || isLoading || answering || visibleAsk || answeredChatsRef.current.has(conversationId)) return;
    if (permission !== "prompt" && permission !== "prompt-with-rationale") return;
    const sessionStartedAt = sessionStartedAtRef.current;
    if (sessionStartedAt === undefined || latestUserMessageAt === undefined || latestUserMessageAt < sessionStartedAt) return;
    let live = true;
    void day2Request("permission-ask", { conversationId, sessionStartedAt }).then(({ ask: offer }) => {
      if (!live || !offer) return;
      setAnswerError(false);
      setAsk({ ...offer, conversationId });
      if (!shownAsksRef.current.has(offer.askId)) {
        shownAsksRef.current.add(offer.askId);
        logEvent("day2_permission_shown", { variant: offer.variant });
      }
    }).catch((error) => console.warn("Could not load notification permission card:", error));
    return () => { live = false; };
  }, [username, conversationId, isLoading, answering, visibleAsk, permission, latestUserMessageAt]);

  const answer = useCallback(async (result: "yes" | "not_now") => {
    const user = getStoredUser();
    if (!visibleAsk || !user || answeringRef.current) return;
    answeringRef.current = true;
    setAnswering(true);
    setAnswerError(false);
    const { askId, variant } = visibleAsk;
    try {
      await recordPermissionResult(askId, variant, result);
      if (result === "yes") {
        const status = await requestAndroidPushPermission();
        if (status === "prompt") return; // Android still reports the permission as undecided.
        const allowed = status === "granted";
        const pending: PendingSystemResult = { askId, variant, result: allowed ? "system_allow" : "system_deny" };
        localStorage.setItem(systemResultKey(user.uid), JSON.stringify(pending));
        setPermission(allowed ? "granted" : "denied");
        refreshRegistrationRef.current(); // Sync the result before registering or disabling the token.
      }
      answeredChatsRef.current.add(visibleAsk.conversationId);
      setAsk((current) => current?.askId === visibleAsk.askId ? null : current);
    } catch (error) {
      console.warn("Could not update notification permission:", error);
      setAnswerError(true);
    } finally {
      answeringRef.current = false;
      setAnswering(false);
    }
  }, [visibleAsk]);

  return { ask: visibleAsk, answer, answering, answerError };
}
