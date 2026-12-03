import { internal } from "../../../../convex/_generated/api";
import { getConvexAdmin, type InternalAdmin } from "@/lib/convex-server";
import { corsHeaders, handleCorsOptions } from "@/lib/cors";
import { authErrorResponse, requireUser } from "@/lib/server-auth";

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
}

export async function OPTIONS(request: Request) {
  return handleCorsOptions(request) ?? new Response(null, { status: 204 });
}

export async function POST(request: Request) {
  const headers = corsHeaders(request);
  const badRequest = () => Response.json({ error: "invalid_request" }, { status: 400, headers });

  try {
    const { uid } = await requireUser(request);
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    const convex = getConvexAdmin() as unknown as InternalAdmin;

    switch (body?.action) {
      case "register":
      case "disable": {
        const { token } = body;
        if (typeof token !== "string" || token.length > 4096 || !/^\S+$/.test(token)) return badRequest();
        const mutation = body.action === "register" ? internal.day2.registerToken : internal.day2.unregisterToken;
        const updated = await convex.mutation(mutation, { uid, token });
        if (!updated && body.action === "register") {
          return Response.json({ error: "account_not_ready" }, { status: 409, headers });
        }
        return Response.json({ ok: true }, { headers });
      }
      case "permission-ask": {
        const { conversationId, sessionStartedAt } = body;
        if (!isIdentifier(conversationId) || typeof sessionStartedAt !== "number" ||
            !Number.isSafeInteger(sessionStartedAt) || sessionStartedAt <= 0) return badRequest();
        const ask = await convex.mutation(internal.day2.offerPermission, { uid, conversationId, sessionStartedAt });
        return Response.json({ ask }, { headers });
      }
      case "permission-result": {
        const { askId, result } = body;
        if (!isIdentifier(askId) || (result !== "yes" && result !== "not_now" &&
            result !== "system_allow" && result !== "system_deny")) return badRequest();
        const updated = await convex.mutation(internal.day2.answerPermission, { uid, askId, result });
        if (!updated) return Response.json({ error: "permission_ask_changed" }, { status: 409, headers });
        return Response.json({ ok: true }, { headers });
      }
      case "open": {
        if (!isIdentifier(body.pushId)) return badRequest();
        const landing = await convex.mutation(internal.day2.openPush, { uid, pushId: body.pushId });
        return Response.json({ landing }, { headers });
      }
      case "opener": {
        if (!isIdentifier(body.pushId)) return badRequest();
        const shown = await convex.mutation(internal.day2.releaseOpener, { uid, pushId: body.pushId });
        return Response.json({ shown }, { headers });
      }
      default:
        return badRequest();
    }
  } catch (error) {
    const authResponse = authErrorResponse(error, request);
    if (authResponse) return authResponse;
    console.error("Day-2 push API failed", error);
    return Response.json({ error: "day2_push_failed" }, { status: 500, headers });
  }
}
