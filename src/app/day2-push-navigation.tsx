"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { getStoredUser } from "@/lib/stored-user";
import { listenForAndroidPushTap } from "@/lib/push-native";

type PushTap = { pushId: string; conversationId: string };
const PushNavigationContext = createContext<{
  ready: boolean;
  tap: PushTap | null;
  clearTap: (tap: PushTap) => void;
}>({ ready: true, tap: null, clearTap: () => {} });

export function useDay2PushNavigation() {
  return useContext(PushNavigationContext);
}

export default function Day2PushNavigation({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [tap, setTap] = useState<PushTap | null>(null);
  const [ready, setReady] = useState(false);
  const clearTap = useCallback((handled: PushTap) => {
    setTap((current) => current === handled ? null : current);
  }, []);

  useEffect(() => {
    let live = true;
    const unsubscribe = listenForAndroidPushTap((notification) => {
      if (!live) return;
      setTap(notification);
      if (window.location.pathname.replace(/\/$/, "") !== "/chat" && getStoredUser()) {
        router.push("/chat");
      }
    });
    void unsubscribe.ready.then(() => { if (live) setReady(true); });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [router]);

  return (
    <PushNavigationContext.Provider value={{ ready, tap, clearTap }}>
      {children}
    </PushNavigationContext.Provider>
  );
}
