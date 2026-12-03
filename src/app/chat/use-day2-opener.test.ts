// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDay2Opener } from "./use-day2-opener";

const { day2Request } = vi.hoisted(() => ({ day2Request: vi.fn() }));
vi.mock("@/lib/day2-push-client", () => ({ day2Request }));
vi.mock("@/lib/analytics", () => ({ logEvent: vi.fn() }));

const opener = { conversationId: "chat", pingMessageId: "ping", pushId: "push", variant: "B" } as const;
const withPing = [{ id: "ping" }];

function advance(ms: number) {
  return act(() => vi.advanceTimersByTimeAsync(ms));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  day2Request.mockReset().mockResolvedValue({ shown: true });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("day-2 opener", () => {
  it("waits four seconds after the notification message is visible in the original conversation", async () => {
    const { result, rerender } = renderHook(
      ({ conversationId, messages }) => useDay2Opener(conversationId, messages),
      { initialProps: { conversationId: "other", messages: withPing } },
    );
    act(() => result.current.queueOpener(opener));
    await advance(4_000);
    rerender({ conversationId: "chat", messages: [] });
    await advance(4_000);
    expect(day2Request).not.toHaveBeenCalled();
    rerender({ conversationId: "chat", messages: withPing });
    await advance(3_999);
    expect(day2Request).not.toHaveBeenCalled();
    await advance(1);
    expect(day2Request).toHaveBeenCalledExactlyOnceWith("opener", { pushId: "push" }, expect.any(AbortSignal));
  });

  it("keeps a cancelled attempt cancelled after more messages arrive", async () => {
    const { result, rerender } = renderHook(
      ({ messages }) => useDay2Opener("chat", messages),
      { initialProps: { messages: withPing } },
    );
    act(() => result.current.queueOpener(opener));
    await advance(2_000);
    act(() => result.current.cancelOpener());
    rerender({ messages: [...withPing, { id: "later" }] });
    await advance(5_000);
    expect(day2Request).not.toHaveBeenCalled();
  });

  it("cancels if the app backgrounds before the greeting finishes loading", async () => {
    const { result, rerender } = renderHook(
      ({ messages }) => useDay2Opener("chat", messages),
      { initialProps: { messages: [] as { id: string }[] } },
    );
    act(() => result.current.queueOpener(opener));
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    rerender({ messages: withPing });
    await advance(4_000);
    expect(day2Request).not.toHaveBeenCalled();
  });
});
