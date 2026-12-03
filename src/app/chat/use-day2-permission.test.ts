// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { PermissionState } from "@capacitor/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setStoredUser } from "@/lib/stored-user";
import { useDay2Permission } from "./use-day2-permission";

const { day2Request, getAndroidPushPermission, requestAndroidPushPermission, logEvent } = vi.hoisted(() => ({
  day2Request: vi.fn(),
  getAndroidPushPermission: vi.fn<() => Promise<PermissionState>>(),
  requestAndroidPushPermission: vi.fn<() => Promise<PermissionState>>(),
  logEvent: vi.fn(),
}));
vi.mock("@capacitor/app", () => ({
  App: { addListener: async () => ({ remove: async () => {} }) },
}));
vi.mock("@/lib/push-native", () => ({
  ANDROID_PUSH_TOKEN_KEY: "machax-day2-push-token",
  getAndroidPushPermission,
  getAndroidPushToken: async () => "device-token",
  isAndroidPushAvailable: () => true,
  listenForAndroidPushToken: () => () => {},
  requestAndroidPushPermission,
}));
vi.mock("@/lib/day2-push-client", () => ({ day2Request }));
vi.mock("@/lib/analytics", () => ({ logEvent }));

const chat = { username: "user", conversationId: "chat", latestUserMessageAt: 1_001, isLoading: false };
const offer = { askId: "ask", variant: "P1", friendId: "friend" };

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  setStoredUser({ username: "user", uid: "firebase-user", signedInAt: 1_000 });
  day2Request.mockReset().mockImplementation(async (action: string) =>
    action === "permission-ask" ? { ask: offer } : { ok: true },
  );
  getAndroidPushPermission.mockReset().mockResolvedValue("prompt");
  requestAndroidPushPermission.mockReset();
  logEvent.mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("day-2 permission", () => {
  it("silently registers when Android already grants notifications", async () => {
    getAndroidPushPermission.mockResolvedValue("granted");
    const { result } = renderHook(() => useDay2Permission(chat));
    await waitFor(() => expect(day2Request).toHaveBeenCalledWith(
      "register", { token: "device-token" }, expect.any(AbortSignal),
    ));
    expect(day2Request.mock.calls.some(([action]) => action === "permission-ask")).toBe(false);
    expect(result.current.ask).toBeNull();
  });

  it("preserves a system denial for a retry after transport failure", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    requestAndroidPushPermission.mockImplementation(async () => {
      getAndroidPushPermission.mockResolvedValue("prompt-with-rationale");
      return "prompt-with-rationale";
    });
    let failed = false;
    day2Request.mockImplementation(async (action: string, args: { result?: string }) => {
      if (action === "permission-ask") return { ask: offer };
      if (args.result === "system_deny" && !failed) {
        failed = true;
        throw new Error("offline");
      }
      return { ok: true };
    });

    const initial = renderHook(() => useDay2Permission(chat));
    await waitFor(() => expect(initial.result.current.ask).toMatchObject(offer));
    await act(() => initial.result.current.answer("yes"));
    await waitFor(() => expect(failed).toBe(true));
    expect(initial.result.current.ask).toBeNull();
    initial.unmount();

    const reopened = renderHook(() => useDay2Permission({ ...chat, conversationId: "next-chat" }));
    await waitFor(() => expect(logEvent).toHaveBeenCalledWith("day2_permission_result", {
      variant: "P1", result: "system_deny",
    }));
    expect(reopened.result.current.ask).toBeNull();
    expect(day2Request.mock.calls.filter(([action]) => action === "permission-ask")).toHaveLength(1);
  });
});
