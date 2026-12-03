import { authedFetch } from "./api";

export type PermissionAsk = { askId: string; variant: "P1" | "P3"; friendId: string };
export type PermissionResult = "yes" | "not_now" | "system_allow" | "system_deny";

export type PushLanding = {
  conversationId: string;
  podFriendIds: string[];
  tag?: string;
  pingMessageId: string;
  variant: "A" | "B" | "C" | "D";
  canOpen: boolean;
};

type Day2Actions = {
  "permission-ask": { args: { conversationId: string; sessionStartedAt: number }; result: { ask: PermissionAsk | null } };
  "permission-result": { args: { askId: string; result: PermissionResult }; result: unknown };
  register: { args: { token: string }; result: unknown };
  disable: { args: { token: string }; result: unknown };
  open: { args: { pushId: string }; result: { landing: PushLanding | null } };
  opener: { args: { pushId: string }; result: { shown: boolean } };
};

export async function day2Request<Action extends keyof Day2Actions>(
  action: Action,
  args: Day2Actions[Action]["args"],
  signal?: AbortSignal,
): Promise<Day2Actions[Action]["result"]> {
  const response = await authedFetch("/api/day2-push", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...args }),
    signal,
  });
  if (!response.ok) throw new Error(`day-2 push ${action} failed: ${response.status}`);
  return response.status === 204 ? undefined : response.json();
}

