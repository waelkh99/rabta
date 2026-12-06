// Doing something to a comment, for the seller.
//
//   POST /comment-action  { "comment": "<uuid>", "action": "reply", "text": "..." }
//
// Built the way send-message is, for the same reasons:
//
//   - the comment is read as the seller, with their JWT. Row level security is
//     what proves the comment is on their own post.
//   - the token is read, and the result written, with the service role. No
//     client may read `account_tokens`, and no client may write comments.
//
// Every refusal is a code, never a sentence. See action.ts.

import { createClient } from "jsr:@supabase/supabase-js@2.116.0";

import { corsHeaders } from "../_shared/origins.ts";
import { createLog, describe } from "../_shared/log.ts";
import {
  type Action,
  ACTIONS,
  actionRequest,
  checkAction,
  type CommentRefusal,
  type CommentRow,
  readActionResult,
} from "./action.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

const service = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const log = createLog(service, "comment-action");

Deno.serve(async (request: Request) => {
  const cors = corsHeaders(request.headers.get("Origin"));
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return refuse("rejected", 405, cors);

  const authorization = request.headers.get("Authorization") ?? "";
  if (!authorization) return refuse("not_found", 401, cors);

  let body: { comment?: string; action?: string; text?: string };
  try {
    body = await request.json();
  } catch {
    return refuse("rejected", 400, cors);
  }

  const action = body.action as Action;
  if (!ACTIONS.includes(action)) return refuse("rejected", 400, cors);
  const text = (body.text ?? "").trim();
  if (!body.comment) return refuse("not_found", 404, cors);

  // As the seller: a comment on someone else's post is simply not there.
  const seller = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { persistSession: false },
    global: { headers: { Authorization: authorization } },
  });

  const { data: row } = await seller
    .from("comments")
    .select(
      "id, workspace_id, post_id, external_id, author_name, sent_at, private_reply_at, deleted_at, " +
        "posts!inner(account_id, connected_accounts!inner(external_id, platform))",
    )
    .eq("id", body.comment)
    .maybeSingle();

  // Named here for the same reason as in send-message: no generated types.
  const found = row as unknown as {
    id: string;
    workspace_id: string;
    post_id: string;
    external_id: string;
    author_name: string | null;
    sent_at: string;
    private_reply_at: string | null;
    deleted_at: string | null;
    posts: { account_id: string; connected_accounts: { external_id: string; platform: string } };
  } | null;

  if (!found || found.deleted_at) return refuse("not_found", 404, cors);

  const accountId = found.posts.account_id;
  const comment: CommentRow = {
    externalId: found.external_id,
    platform: found.posts.connected_accounts.platform as CommentRow["platform"],
    accountExternalId: found.posts.connected_accounts.external_id,
    sentAt: found.sent_at,
    privateReplyAt: found.private_reply_at,
  };

  const wrong = checkAction(action, comment, text, new Date());
  if (wrong) return refuse(wrong, wrong === "private_reply_used" || wrong === "private_reply_expired" ? 409 : 400, cors);

  const { data: token } = await service
    .from("account_tokens")
    .select("access_token")
    .eq("account_id", accountId)
    .maybeSingle();
  if (!token) return refuse("disconnected", 409, cors);

  const { url, init } = actionRequest(action, comment, text, token.access_token);

  let answer: unknown;
  try {
    answer = await fetch(url, init).then((r) => r.json());
  } catch (error) {
    await log("error", "meta_unreachable", { comment: found.id, action, error: describe(error) }, found.workspace_id);
    return refuse("unreachable", 502, cors);
  }

  const result = readActionResult(action, answer);
  if ("refusal" in result) {
    await log("warn", "comment_action_refused", { comment: found.id, action, refusal: result.refusal, detail: result.detail }, found.workspace_id);
    if (result.refusal === "disconnected") {
      await service.from("connected_accounts").update({ status: "needs_reconnect" }).eq("id", accountId);
    }
    return refuse(result.refusal, 502, cors);
  }

  // Meta has done it. What follows records it here; a failure to record is
  // logged and the action still reported as done, because asking the seller
  // to do it again would do it twice on Meta. The webhook brings most of
  // these back a moment later in any case.
  try {
    await record(action, found, comment, accountId, text, result);
  } catch (error) {
    await log("error", "comment_action_not_stored", { comment: found.id, action, error: describe(error) }, found.workspace_id);
  }

  return json({ ok: true }, 200, cors);
});

async function record(
  action: Action,
  found: { id: string; workspace_id: string; post_id: string; external_id: string; author_name: string | null },
  comment: CommentRow,
  accountId: string,
  text: string,
  result: { id?: string; recipientId?: string; mid?: string },
): Promise<void> {
  const now = new Date().toISOString();
  const update = (changes: Record<string, unknown>) =>
    service.from("comments").update(changes).eq("id", found.id).then(({ error }) => {
      if (error) throw error;
    });

  switch (action) {
    case "reply": {
      // Stored under the id Meta gave it, so the webhook's copy is a duplicate.
      const { error } = await service.from("comments").upsert({
        post_id: found.post_id,
        workspace_id: found.workspace_id,
        external_id: result.id,
        parent_external_id: found.external_id,
        author_external_id: comment.accountExternalId,
        from_shop: true,
        text,
        sent_at: now,
      }, { onConflict: "external_id", ignoreDuplicates: true });
      if (error) throw error;
      return;
    }
    case "private_reply": {
      // The conversation this opens, keyed the way every DM is: the account
      // and the customer's messaging id, which Meta returned.
      await service.from("conversations").upsert({
        account_id: accountId,
        workspace_id: found.workspace_id,
        customer_external_id: result.recipientId,
        customer_name: found.author_name,
      }, { onConflict: "account_id,customer_external_id", ignoreDuplicates: true });
      const { data: conversation, error } = await service
        .from("conversations")
        .select("id")
        .eq("account_id", accountId)
        .eq("customer_external_id", result.recipientId)
        .single();
      if (error) throw error;

      // Under Meta's id, so the echo arriving through the webhook is a duplicate.
      await service.from("messages").upsert({
        conversation_id: conversation.id,
        workspace_id: found.workspace_id,
        mid: result.mid,
        direction: "outbound",
        text,
        sent_at: now,
      }, { onConflict: "mid", ignoreDuplicates: true });

      await update({ private_reply_conversation_id: conversation.id, private_reply_at: now });
      return;
    }
    case "hide":
    case "unhide":
      return await update({ hidden: action === "hide" });
    case "delete":
      return await update({ deleted_at: now });
    case "like":
    case "unlike":
      return await update({ liked: action === "like" });
  }
}

function refuse(reason: CommentRefusal, status: number, cors: Record<string, string>): Response {
  return json({ reason }, status, cors);
}

function json(body: unknown, status: number, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "content-type": "application/json; charset=utf-8" },
  });
}
