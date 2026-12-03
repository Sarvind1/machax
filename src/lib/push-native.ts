import { Capacitor, registerPlugin, type PermissionState, type PluginListenerHandle } from "@capacitor/core";

export type AndroidPushTap = { pushId: string; conversationId: string };

export const ANDROID_PUSH_TOKEN_KEY = "machax-day2-push-token";

const notifications = registerPlugin<{
  getEnabled(): Promise<{ enabled: boolean }>;
  clearRegistration(): Promise<void>;
}>("Day2Notifications");

function loadMessaging() {
  // Keep the Capacitor plugin proxy inside its module while resolving the import.
  return import("@capacitor-firebase/messaging");
}

export function isAndroidPushAvailable(): boolean {
  return Capacitor.getPlatform() === "android" && Capacitor.isPluginAvailable("FirebaseMessaging");
}

export async function getAndroidPushPermission(): Promise<PermissionState> {
  if (!isAndroidPushAvailable()) return "denied";
  const { FirebaseMessaging } = await loadMessaging();
  const { receive } = await FirebaseMessaging.checkPermissions();
  // Firebase Messaging reports "granted" below Android 13 even when the user
  // disabled app notifications. Channel settings can also mute them on newer Android.
  if (receive === "granted" && !(await notifications.getEnabled()).enabled) return "denied";
  return receive;
}

export async function requestAndroidPushPermission(): Promise<PermissionState> {
  if (!isAndroidPushAvailable()) return "denied";
  const { FirebaseMessaging } = await loadMessaging();
  const { receive } = await FirebaseMessaging.requestPermissions();
  if (receive === "granted" && !(await notifications.getEnabled()).enabled) return "denied";
  return receive;
}

export async function getAndroidPushToken(): Promise<string | null> {
  if (!isAndroidPushAvailable()) return null;
  const { FirebaseMessaging } = await loadMessaging();
  const { token } = await FirebaseMessaging.getToken();
  return token || null;
}

export function listenForAndroidPushToken(listener: (token: string) => void): () => void {
  if (!isAndroidPushAvailable()) return () => {};
  let active = true;
  let subscription: PluginListenerHandle | undefined;
  void loadMessaging()
    .then(({ FirebaseMessaging }) => FirebaseMessaging.addListener("tokenReceived", ({ token }) => {
      if (active && token) listener(token);
    }))
    .then((handle) => {
      if (!active) return handle.remove();
      subscription = handle;
    })
    .catch((error) => console.warn("[day2] token listener failed", error));
  return () => {
    active = false;
    void subscription?.remove();
  };
}

const tapListeners = new Set<(tap: AndroidPushTap) => void>();
let tapRegistration: Promise<void> | undefined;
let pendingTap: AndroidPushTap | undefined;

function readTap(data: unknown): AndroidPushTap | null {
  if (!data || typeof data !== "object") return null;
  const { kind, pushId, conversationId } = data as Record<string, unknown>;
  if (kind !== "day2" || typeof pushId !== "string" || !pushId || typeof conversationId !== "string" || !conversationId) {
    return null;
  }
  return { pushId, conversationId };
}

export function listenForAndroidPushTap(listener: (tap: AndroidPushTap) => void): (() => void) & { ready: Promise<void> } {
  if (!isAndroidPushAvailable()) return Object.assign(() => {}, { ready: Promise.resolve() });
  tapListeners.add(listener);
  if (pendingTap) {
    const tap = pendingTap;
    pendingTap = undefined;
    listener(tap);
  }

  // Keep the native listener for the WebView lifetime, including navigation
  // between pages. Capacitor delivers the launch intent as a retained event.
  tapRegistration ??= loadMessaging().then(async ({ FirebaseMessaging }) => {
    await FirebaseMessaging.addListener("notificationActionPerformed", ({ actionId, notification }) => {
      if (actionId !== "tap") return;
      const tap = readTap(notification.data);
      if (!tap) return;
      if (tapListeners.size === 0) pendingTap = tap;
      else tapListeners.forEach((onTap) => onTap(tap));
    });
    // The Capacitor listener promise resolves once the request is queued. This
    // round trip waits for Android to process it and deliver any retained tap.
    await FirebaseMessaging.checkPermissions().catch(() => {});
  }).catch((error) => {
    tapRegistration = undefined;
    console.warn("[day2] notification tap listener failed", error);
  });

  return Object.assign(() => { tapListeners.delete(listener); }, { ready: tapRegistration });
}

// Remove the device association while its Firebase user can still authorize
// the request. Start FCM token deletion independently of that API request.
export async function clearAndroidPushRegistration(): Promise<void> {
  if (!isAndroidPushAvailable()) return;
  const token = localStorage.getItem(ANDROID_PUSH_TOKEN_KEY);
  if (!token) return;
  localStorage.removeItem(ANDROID_PUSH_TOKEN_KEY);
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 2_000);
  try {
    const { authedFetch } = await import("./api");
    await Promise.allSettled([
      notifications.clearRegistration(),
      authedFetch("/api/day2-push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "disable", token }),
        signal: abort.signal,
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}
