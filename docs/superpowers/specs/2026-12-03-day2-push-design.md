# Day-2 push: "what's up" from a friend — design

Date: 2026-12-03. Status: draft for approval.

## Why

Ads now bring installs at about ₹27 each, and about half of those people sign up, but almost nobody comes back the next day (1 of 7 sign-ups from 1 Dec returned). The app has no way to reach someone after they leave. This feature gives it one: a friend from their group pings them a day later, and when they open the app a conversation is already going.

Success = more sign-ups who chat again the day after. The direct number to watch is the share of pushes that end with the user sending a message within 10 minutes of opening it.

## What the user sees

1. **Permission ask (during the first chat after sign-in).** After the user's 3rd message following sign-in, a character from the pod shows a card inside the chat with two buttons. Copy is A/B tested:
   - P1: "ok wait — if I think of something later, can I ping you? 👀"  [Yes, ping me] [Not now]
   - P3: "we gossip when you're gone. want in on it?"  [Yes, ping me] [Not now]
   "Yes" opens Android's system permission popup. "Not now" hides the card; it comes back once, in a later chat. After two "Not now"s, or a "Don't allow" on the system popup, we never ask again.
   The character saying it is the top scorer (see Scoring) in that conversation.
2. **The push, 23 hours after their last message.** Title is the character's name, body "what's up 👀", e.g. **Reeva:** what's up 👀. Sent once per quiet spell, every spell, no cap (decided): if they don't come back, no second push; if they come back and go quiet for 23 h again, they get another push.
3. **Landing.** Tapping the push opens the conversation they last used, scrolled to the end, where Reeva's "what's up 👀" is already the last message.
4. **The opener.** If the user hasn't typed anything (input empty, nothing sent) within 4 seconds of landing, a *different* character from the pod sends a preloaded opener. One of 4 openers, assigned randomly per user and kept for that user:
   - A, random question: "ok random q — best thing that happened to you this week?"
   - B, recalls the last chat (AI-written): e.g. "wait did you ever sort out the thing with your manager??"
   - C, light debate: "settle this for us: chai or coffee at 2am"
   - D, tease plus the last chat (AI-written): e.g. "you vanished mid-story yesterday. what happened with Riya 👀"
   B and D fall back to A when the last chat has fewer than 3 user messages.
   A and C are fixed lists (a few lines each, picked at random) so the same user doesn't get the identical line twice.

## Scoring (who says "what's up", who opens)

Within the pod of the conversation being reopened, score each character over that conversation only (pods differ per chat):
`score = messages that character sent + 3 × times the user named them` (case-insensitive whole-word name match on the user's messages; same rule as `speaker-selection.ts`).
Top scorer sends "what's up". The second scorer sends the opener. Ties are broken at random.

## Who gets it

- Signed-in users on the Android app who allowed notifications.
- **Out-of-credit users (decided):** if their balance is below $0.03 when the push is sent, add a $0.03 top-up (a ledger grant, kind marked as a day-2 top-up) so their first replies aren't blocked by the paywall. Roughly 3 messages.
- Not guests (no account to tie a phone to), not web users (no web push), not iOS (no iOS app).

## Approaches considered

| | Plugin | Trigger | Trade-off |
|---|---|---|---|
| **A (chosen)** | Firebase Cloud Messaging via `@capacitor-firebase/messaging` (same family as the auth/analytics plugins already used) | Cron every 15 minutes finds users whose last message was 23h ago and sends | Fits the existing setup, no new vendor; push can land up to 15 min late |
| B | Same | One scheduled job per user at exactly last-message + 23h, moved on every new message | On time, but more moving parts and harder to debug |
| C | OneSignal | OneSignal scheduling | Ready dashboard, but a new vendor/account, and openers + A/B still ours |

The user picked A.

## Parts

- **App (Android, needs a new build: versionCode 12, 1.10):** messaging plugin, the permission card, saving the phone's push token, handling a push tap → open that conversation, the 4-second no-typing timer that asks for the opener, analytics events.
- **Server:** a push-token table; a cron (`convex/crons.ts`, none exists yet) that finds due users, picks characters, writes the "what's up" message into the conversation, prepares the opener (AI for B/D) and sends the push; an endpoint the app calls after 4 s to release the opener into the chat.
- **Tracking:** one row per push: user, conversation, "what's up" character, opener variant, opener character, opener text, sent at, opened at, opener shown at, first user message at. One row per permission ask: user, variant (P1/P3), shown at, result (yes / not now / system allow / system deny).

## Decided

- Push timing: 23 h after the user's last message, checked every 15 min; repeats for every quiet spell.
- Low-credit top-up: $0.03 added with the push when balance is under $0.03.
- Permission ask: in-chat card from a character after the 3rd message post-sign-in; A/B P1 vs P3.
- Openers: A/B/C/D above, 4 s no-typing trigger, different character from the "what's up" one.
- Push text fixed ("what's up 👀"), only the opener is tested.
- Success metric: user message within 10 min of opening the push.

## My calls (correct if wrong)

- "Last used" = the user's last sent message, not last app open (opens without chatting aren't recorded today).
- The "what's up" message is written into the chat when the push is sent, so it's there even if they open the app from the icon instead of the push. The opener only fires when they arrive via the push.
- If they open from the icon instead, the existing follow-up check still runs; when a day-2 push is pending for that user it takes priority and the follow-up is skipped that launch.
- Android below 13 needs no permission popup: register the token silently and skip the card.
- Variants are assigned by a hash of the username, so they're stable and need no extra storage.
- Users already signed in when they update to 1.10 get the permission card after their 3rd message in their next chat (same rules), so the existing ~177 accounts are reachable too.
- Language: "what's up 👀" and openers A/C have an English and a Hinglish version; pick by the language detected in the user's last chat (reuse the follow-up route's detection). B/D follow the last chat's language.
- Pod of one character: that same character sends the opener.

## Non-goals

- A second push in the same quiet spell, quiet hours, guest or web push, iOS.
- An admin dashboard; results are read from the tracking tables by query.

## Anti-goals (would be failures even if it "works")

- A push that opens an empty or brand-new chat instead of the one with "what's up" in it.
- The opener landing while the user is mid-typing.
- More than one push per quiet spell.
- A character's push or opener in a language or tone the user didn't use with them (B/D must follow the last chat's language).

## Left to the builder

- Whether the cron sends from a Convex Node action or calls a Vercel route (AI opener generation lives in the Next.js lib today, `callModel` in `src/lib/orchestrator.ts`).
- Where the Firebase service account for sending lives (Convex or Vercel env).
- Exact table names and fields, cleanup of dead tokens.

## Notes

- Another session's unmerged branch `activation-nudges` also changes `src/app/api/follow-up/route.ts` and `src/app/chat/chat-page.tsx`; expect merge conflicts there.
- Play release is manual: after Google approves, someone clicks Publish (see the android-release memory).
