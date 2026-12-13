// What the seller can do to a comment: functions/comment-action/action.ts.

import { strict as assert } from "node:assert";
import { describe, test } from "node:test";

import {
  actionRequest,
  checkAction,
  type CommentRow,
  readActionResult,
} from "../functions/comment-action/action.ts";

const NOW = new Date("2026-12-06T12:00:00Z");
const fb: CommentRow = {
  externalId: "55_700",
  platform: "messenger",
  accountExternalId: "111",
  sentAt: "2026-12-06T10:00:00Z",
  privateReplyAt: null,
};
const ig: CommentRow = { ...fb, externalId: "17900", platform: "instagram", accountExternalId: "1784" };

const bodyOf = (init: RequestInit) => JSON.parse(String(init.body));

describe("what is refused before Meta is asked", () => {
  test("a reply needs words, and not too many", () => {
    assert.equal(checkAction("reply", fb, "   ", NOW), "empty");
    assert.equal(checkAction("private_reply", fb, "", NOW), "empty");
    assert.equal(checkAction("reply", ig, "x".repeat(1001), NOW), "too_long");
    assert.equal(checkAction("reply", fb, "x".repeat(1001), NOW), null);
    assert.equal(checkAction("reply", fb, "متوفر", NOW), null);
  });

  test("hide, delete and like need no words", () => {
    for (const action of ["hide", "unhide", "delete", "like", "unlike"] as const) {
      assert.equal(checkAction(action, fb, "", NOW), null, action);
    }
  });

  test("Instagram comments cannot be liked", () => {
    assert.equal(checkAction("like", ig, "", NOW), "not_supported");
    assert.equal(checkAction("unlike", ig, "", NOW), "not_supported");
  });

  test("one private reply per comment, within 7 days", () => {
    assert.equal(checkAction("private_reply", { ...fb, privateReplyAt: "2026-12-06T11:00:00Z" }, "hi", NOW), "private_reply_used");
    assert.equal(checkAction("private_reply", { ...fb, sentAt: "2026-11-29T11:59:00Z" }, "hi", NOW), "private_reply_expired");
    assert.equal(checkAction("private_reply", { ...fb, sentAt: "2026-11-29T12:01:00Z" }, "hi", NOW), null);
  });
});

describe("the Graph call for each action", () => {
  test("a public reply: a comment on Facebook, a reply on Instagram", () => {
    const f = actionRequest("reply", fb, "متوفر", "tok");
    assert.equal(f.url, "https://graph.facebook.com/v26.0/55_700/comments");
    assert.deepEqual(bodyOf(f.init), { message: "متوفر", access_token: "tok" });
    const i = actionRequest("reply", ig, "yes", "tok");
    assert.equal(i.url, "https://graph.facebook.com/v26.0/17900/replies");
  });

  test("a private reply goes from the account, addressed by the comment", () => {
    const f = actionRequest("private_reply", fb, "السعر 20", "tok");
    assert.equal(f.url, "https://graph.facebook.com/v26.0/111/messages");
    assert.deepEqual(bodyOf(f.init), { recipient: { comment_id: "55_700" }, message: { text: "السعر 20" }, access_token: "tok" });
    // Instagram's goes from the linked Page, as Meta's Instagram messaging
    // guide sends it with a Page token. Sent from the Instagram account's own
    // id, Meta refused it (#200, "granular scopes for IG private reply") on
    // 13 December; that id is for Instagram Login. /me is the Page here,
    // because the stored token is the Page's.
    const i = actionRequest("private_reply", ig, "hi", "tok");
    assert.equal(i.url, "https://graph.facebook.com/v26.0/me/messages");
    assert.deepEqual(bodyOf(i.init), { recipient: { comment_id: ig.externalId }, message: { text: "hi" }, access_token: "tok" });
  });

  test("hiding uses each platform's own field", () => {
    assert.deepEqual(bodyOf(actionRequest("hide", fb, "", "tok").init), { is_hidden: "true", access_token: "tok" });
    assert.deepEqual(bodyOf(actionRequest("unhide", fb, "", "tok").init), { is_hidden: "false", access_token: "tok" });
    assert.deepEqual(bodyOf(actionRequest("hide", ig, "", "tok").init), { hide: "true", access_token: "tok" });
  });

  test("delete, like and unlike", () => {
    const d = actionRequest("delete", fb, "", "tok");
    assert.equal(d.init.method, "DELETE");
    assert.equal(d.url, "https://graph.facebook.com/v26.0/55_700?access_token=tok");
    assert.equal(actionRequest("like", fb, "", "tok").init.method, "POST");
    assert.match(actionRequest("like", fb, "", "tok").url, /\/55_700\/likes\?/);
    assert.equal(actionRequest("unlike", fb, "", "tok").init.method, "DELETE");
  });
});

describe("reading Meta's answer", () => {
  test("a reply's id, a private reply's customer and message", () => {
    assert.deepEqual(readActionResult("reply", { id: "55_800" }), { ok: true, id: "55_800" });
    const p = readActionResult("private_reply", { recipient_id: "psid_1", message_id: "m_abc" });
    assert.deepEqual(p, { ok: true, recipientId: "psid_1", mid: "m_abc" });
  });

  test("success on the others", () => {
    assert.deepEqual(readActionResult("hide", { success: true }), { ok: true });
    assert.deepEqual(readActionResult("delete", { success: true }), { ok: true });
  });

  test("a dead token is told apart from every other refusal", () => {
    const dead = readActionResult("hide", { error: { code: 190, message: "expired" } });
    assert.deepEqual(dead, { refusal: "disconnected", detail: "expired" });
    const other = readActionResult("reply", { error: { code: 100, message: "bad" } });
    assert.equal("refusal" in other && other.refusal, "rejected");
  });

  test("an answer without what was asked for is not success", () => {
    assert.equal("refusal" in readActionResult("reply", { success: true }), true);
    assert.equal("refusal" in readActionResult("private_reply", { recipient_id: "x" }), true);
    assert.equal("refusal" in readActionResult("hide", { success: false }), true);
  });
});
