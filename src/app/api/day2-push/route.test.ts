import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthError, requireUser } from "@/lib/server-auth";
import { POST } from "./route";

const mutation = vi.hoisted(() => vi.fn());
vi.mock("@/lib/server-auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/server-auth")>(),
  requireUser: vi.fn(),
}));
vi.mock("@/lib/convex-server", () => ({ getConvexAdmin: () => ({ mutation }) }));

function request(body: Record<string, unknown>) {
  return new Request("http://localhost/api/day2-push", {
    method: "POST",
    headers: { origin: "http://localhost", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  mutation.mockReset();
  vi.mocked(requireUser).mockReset();
  vi.mocked(requireUser).mockResolvedValue({ uid: "verified", googleId: "google", emailVerified: true });
});

describe("day-2 push API", () => {
  it("requires a Google-authenticated account for token registration", async () => {
    vi.mocked(requireUser).mockRejectedValue(new AuthError());
    const response = await POST(request({ action: "register", token: "device-token" }));
    expect(response.status).toBe(401);
    expect(mutation).not.toHaveBeenCalled();
  });

  it("opens the push using the authenticated UID and server-selected conversation", async () => {
    const landing = { conversationId: "original-chat", pingMessageId: "ping", canOpen: true };
    mutation.mockResolvedValue(landing);
    const response = await POST(request({
      action: "open", pushId: "push", uid: "spoofed", conversationId: "other-chat",
    }));
    expect(getFunctionName(mutation.mock.calls[0][0])).toBe("day2:openPush");
    expect(mutation.mock.calls[0][1]).toEqual({ uid: "verified", pushId: "push" });
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost");
    expect(await response.json()).toEqual({ landing });
  });

  it("rejects malformed permission attempts before calling Convex", async () => {
    const response = await POST(request({ action: "permission-ask", conversationId: "chat", sessionStartedAt: "today" }));
    expect(response.status).toBe(400);
    expect(mutation).not.toHaveBeenCalled();
  });
});
