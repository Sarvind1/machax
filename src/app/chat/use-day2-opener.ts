import { useCallback, useEffect, useRef, useState } from "react";
import { logEvent } from "@/lib/analytics";
import { day2Request, type PushLanding } from "@/lib/day2-push-client";

const OPENER_DELAY_MS = 4_000;

type PendingOpener = Pick<PushLanding, "conversationId" | "pingMessageId" | "variant"> & { pushId: string };
type Attempt = PendingOpener & { controller: AbortController };

export function useDay2Opener(conversationId: string | null, messages: readonly { id: string }[]) {
  const [pending, setPending] = useState<Attempt | null>(null);
  const attemptRef = useRef<Attempt | null>(null);

  const cancelOpener = useCallback(() => {
    const attempt = attemptRef.current;
    if (!attempt) return;
    attempt.controller.abort();
    attemptRef.current = null;
    setPending(null);
  }, []);

  const queueOpener = useCallback((opener: PendingOpener) => {
    attemptRef.current?.controller.abort();
    const attempt = { ...opener, controller: new AbortController() };
    attemptRef.current = attempt;
    setPending(attempt);
  }, []);

  useEffect(() => {
    if (!pending) return;
    const cancelIfHidden = () => { if (document.hidden) cancelOpener(); };
    document.addEventListener("visibilitychange", cancelIfHidden);
    cancelIfHidden();
    return () => document.removeEventListener("visibilitychange", cancelIfHidden);
  }, [pending, cancelOpener]);

  const pingLoaded = !!pending && messages.some((message) => message.id === pending.pingMessageId);
  useEffect(() => {
    if (!pending || !pingLoaded || conversationId !== pending.conversationId) return;
    const timer = setTimeout(async () => {
      if (document.hidden || pending.controller.signal.aborted) return;
      try {
        const { shown } = await day2Request("opener", { pushId: pending.pushId }, pending.controller.signal);
        if (shown) logEvent("day2_opener_shown", { variant: pending.variant });
      } catch (error) {
        if (!pending.controller.signal.aborted) console.warn("Could not release day-2 opener:", error);
      } finally {
        if (attemptRef.current === pending) cancelOpener();
      }
    }, OPENER_DELAY_MS);

    return () => clearTimeout(timer);
  }, [pending, conversationId, pingLoaded, cancelOpener]);

  useEffect(() => () => attemptRef.current?.controller.abort(), []);

  return { cancelOpener, queueOpener };
}
