import FriendAvatar from "@/components/friend-avatar";
import type { Friend } from "@/lib/friends";

const COPY = {
  P1: "ok wait — if I think of something later, can I ping you? 👀",
  P3: "we gossip when you're gone. want in on it?",
};

export default function Day2PermissionCard({
  friend,
  variant,
  answering,
  answerError,
  onAnswer,
}: {
  friend: Friend;
  variant: keyof typeof COPY;
  answering: boolean;
  answerError: boolean;
  onAnswer: (result: "yes" | "not_now") => void;
}) {
  return (
    <div className="chat-day2-permission" role="group" aria-label={`Notification invitation from ${friend.name}`}>
      <div className="chat-day2-permission-friend">
        <FriendAvatar id={friend.id} size={28} />
        <span>{friend.name}</span>
      </div>
      <p>{COPY[variant]}</p>
      <div className="chat-day2-permission-actions">
        <button type="button" disabled={answering} onClick={() => onAnswer("yes")}>Yes, ping me</button>
        <button type="button" disabled={answering} onClick={() => onAnswer("not_now")}>Not now</button>
      </div>
      {answerError && <p role="status">couldn’t update notifications. try again.</p>}
    </div>
  );
}
