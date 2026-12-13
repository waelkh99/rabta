// What the seller can do to a comment, as decisions that can be tested
// without a network. The function in index.ts does the reading and writing.
//
// Settled with the owner on 6 December 2026: reply in public, reply in
// private, hide and unhide, delete, and like and unlike on Facebook. Like
// send-message, every refusal is a code and never a sentence.
//
// Free of Deno-specific APIs so the same code runs under test.

import { canonicalMid } from "../_shared/mid.ts";
import { checkText, GRAPH } from "../send-message/send.ts";

export type Action = "reply" | "private_reply" | "hide" | "unhide" | "delete" | "like" | "unlike";

export const ACTIONS: readonly Action[] = ["reply", "private_reply", "hide", "unhide", "delete", "like", "unlike"];

export type CommentRefusal =
  | "empty"
  | "too_long"
  | "not_found"
  | "disconnected"
  | "rejected"
  | "unreachable"
  | "not_supported" // liking, on Instagram: its API cannot
  | "private_reply_used" // Meta allows one private reply per comment
  | "private_reply_expired"; // and only within 7 days of the comment

/** Meta allows a private reply within this long of the comment. */
export const PRIVATE_REPLY_DAYS = 7;

// Public replies are held to the platform's message limit too, so a public
// and a private reply are refused at the same length.

export interface CommentRow {
  externalId: string;
  platform: "messenger" | "instagram";
  accountExternalId: string;
  sentAt: string;
  privateReplyAt: string | null;
}

/** Why the action cannot be done, before Meta is asked. Null when it can. */
export function checkAction(
  action: Action,
  comment: CommentRow,
  text: string,
  now: Date,
): CommentRefusal | null {
  if ((action === "like" || action === "unlike") && comment.platform === "instagram") return "not_supported";

  if (action === "reply" || action === "private_reply") {
    const wrong = checkText(text, comment.platform);
    if (wrong === "empty" || wrong === "too_long") return wrong;
  }

  if (action === "private_reply") {
    if (comment.privateReplyAt) return "private_reply_used";
    const age = now.getTime() - new Date(comment.sentAt).getTime();
    if (age > PRIVATE_REPLY_DAYS * 86_400_000) return "private_reply_expired";
  }

  return null;
}

/** The Graph call for the action. The token travels in the body or query, as send-message sends it. */
export function actionRequest(
  action: Action,
  comment: CommentRow,
  text: string,
  token: string,
): { url: string; init: RequestInit } {
  const id = encodeURIComponent(comment.externalId);
  const form = (fields: Record<string, unknown>): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...fields, access_token: token }),
  });
  const withToken = (path: string) => `${GRAPH}/${path}?access_token=${encodeURIComponent(token)}`;
  const instagram = comment.platform === "instagram";

  switch (action) {
    case "reply":
      // Facebook answers a comment with a comment on it; Instagram with a reply.
      return { url: `${GRAPH}/${id}/${instagram ? "replies" : "comments"}`, init: form({ message: text }) };
    case "private_reply":
      // A message to whoever wrote the comment, addressed by the comment.
      // Facebook's goes from the Page. Instagram's goes from the Page linked
      // to the account — `/me` with the Page token we hold — as Meta's
      // Instagram messaging guide sends it: from the Instagram account's own
      // id, Meta refused it for want of Instagram Login's scopes (13 Dec).
      return {
        url: `${GRAPH}/${instagram ? "me" : encodeURIComponent(comment.accountExternalId)}/messages`,
        init: form({ recipient: { comment_id: comment.externalId }, message: { text } }),
      };
    case "hide":
    case "unhide":
      return {
        url: `${GRAPH}/${id}`,
        init: form({ [instagram ? "hide" : "is_hidden"]: action === "hide" ? "true" : "false" }),
      };
    case "delete":
      return { url: withToken(id), init: { method: "DELETE" } };
    case "like":
      return { url: withToken(`${id}/likes`), init: { method: "POST" } };
    case "unlike":
      return { url: withToken(`${id}/likes`), init: { method: "DELETE" } };
  }
}

export type ActionResult =
  | { ok: true; id?: string; recipientId?: string; mid?: string }
  | { refusal: CommentRefusal; detail: string };

/** What Meta's answer means for the action. */
export function readActionResult(action: Action, body: unknown): ActionResult {
  const a = (body ?? {}) as {
    id?: string;
    success?: boolean;
    recipient_id?: string;
    message_id?: string;
    error?: { message?: string; code?: number };
  };

  if (a.error) {
    const detail = a.error.message ?? JSON.stringify(body);
    // 190: the token is dead, the one failure the seller must act on.
    return { refusal: a.error.code === 190 ? "disconnected" : "rejected", detail };
  }

  if (action === "reply" && a.id) return { ok: true, id: a.id };
  if (action === "private_reply" && a.message_id && a.recipient_id) {
    return { ok: true, recipientId: a.recipient_id, mid: canonicalMid(a.message_id) };
  }
  if (action !== "reply" && action !== "private_reply" && a.success === true) return { ok: true };

  return { refusal: "rejected", detail: JSON.stringify(body) };
}
