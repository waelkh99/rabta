// Comments from the webhook: parse.ts (parseComments) and meta-webhook/comments.ts.

import { strict as assert } from "node:assert";
import { describe, test } from "node:test";

import { type NormalisedComment, parseComments, parseWebhookPayload } from "../functions/meta-webhook/parse.ts";
import { type CommentStore, postRequest, processComment, readPost } from "../functions/meta-webhook/comments.ts";

const PAGE = "111";
const IG = "1784";

function feed(value: Record<string, unknown>) {
  return { object: "page", entry: [{ id: PAGE, time: 1765000000, changes: [{ field: "feed", value }] }] };
}

const fbComment = {
  from: { id: "9001", name: "Ahmad K" },
  post: { status_type: "added_photos", is_published: true, promotion_status: "inactive", id: `${PAGE}_55` },
  message: "بكم هذا؟",
  post_id: `${PAGE}_55`,
  comment_id: "55_700",
  created_time: 1765000000,
  item: "comment",
  parent_id: `${PAGE}_55`,
  verb: "add",
};

const igComment = {
  object: "instagram",
  entry: [{
    id: IG,
    time: 1765000100,
    changes: [{
      field: "comments",
      value: {
        from: { id: "4242", username: "sara.jo" },
        media: { id: "18000", media_product_type: "FEED" },
        id: "17900",
        text: "price?",
      },
    }],
  }],
};

describe("parsing comments", () => {
  test("a Facebook comment on a post", () => {
    const { comments } = parseComments(feed(fbComment));
    assert.deepEqual(comments, [{
      accountExternalId: PAGE,
      platform: "messenger",
      postExternalId: `${PAGE}_55`,
      externalId: "55_700",
      parentExternalId: null,
      authorExternalId: "9001",
      authorName: "Ahmad K",
      fromShop: false,
      text: "بكم هذا؟",
      attachmentUrl: null,
      sentAt: "2025-12-06T05:46:40.000Z",
      verb: "add",
      isAd: false,
      adTitle: null,
    }]);
  });

  test("a Facebook reply to a comment keeps its parent; the Page's own reply is the shop's", () => {
    const { comments } = parseComments(feed({ ...fbComment, comment_id: "55_701", parent_id: "55_700", from: { id: PAGE, name: "Shop" } }));
    assert.equal(comments[0].parentExternalId, "55_700");
    assert.equal(comments[0].fromShop, true);
  });

  test("a Facebook comment on an ad is marked as one", () => {
    const unpublished = parseComments(feed({ ...fbComment, post: { ...fbComment.post, is_published: false } }));
    assert.equal(unpublished.comments[0].isAd, true);
    const promoted = parseComments(feed({ ...fbComment, post: { ...fbComment.post, promotion_status: "active" } }));
    assert.equal(promoted.comments[0].isAd, true);
  });

  test("Facebook's other verbs come through, and other feed items are skipped", () => {
    for (const verb of ["edited", "remove", "hide", "unhide"]) {
      assert.equal(parseComments(feed({ ...fbComment, verb })).comments[0].verb, verb);
    }
    const reaction = parseComments(feed({ item: "reaction", verb: "add", post_id: `${PAGE}_55` }));
    assert.deepEqual(reaction.comments, []);
    assert.equal(reaction.skipped.length, 1);
    assert.deepEqual(parseComments(feed({ ...fbComment, verb: "block" })).comments, []);
  });

  test("an Instagram comment, with the entry's time", () => {
    const { comments } = parseComments(igComment);
    assert.equal(comments.length, 1);
    assert.deepEqual(
      { ...comments[0] },
      {
        accountExternalId: IG,
        platform: "instagram",
        postExternalId: "18000",
        externalId: "17900",
        parentExternalId: null,
        authorExternalId: "4242",
        authorName: "sara.jo",
        fromShop: false,
        text: "price?",
        attachmentUrl: null,
        sentAt: "2025-12-06T05:48:20.000Z",
        verb: "add",
        isAd: false,
        adTitle: null,
      },
    );
  });

  test("an Instagram comment on an ad carries the ad", () => {
    const ad = structuredClone(igComment);
    ad.entry[0].changes[0].value.media = { id: "18000", media_product_type: "FEED", ad_id: "6001", ad_title: "Summer sale" } as never;
    const [c] = parseComments(ad).comments;
    assert.equal(c.isAd, true);
    assert.equal(c.adTitle, "Summer sale");
  });

  test("messages and comments are read separately from the same delivery", () => {
    const mixed = feed(fbComment) as Record<string, any>;
    mixed.entry[0].messaging = [{
      sender: { id: "9001" },
      recipient: { id: PAGE },
      timestamp: 1765000000000,
      message: { mid: "m_1", text: "hi" },
    }];
    assert.equal(parseWebhookPayload(mixed).messages.length, 1);
    assert.equal(parseComments(mixed).comments.length, 1);
    assert.deepEqual(parseComments({ object: "whatsapp_business_account", entry: [] }).comments, []);
  });
});

/** An in-memory store, holding what the Supabase one would. */
function memoryStore(accounts: Record<string, string> = { [`messenger:${PAGE}`]: "acc1", [`instagram:${IG}`]: "acc2" }) {
  const posts: { id: string; accountId: string; externalId: string; isAd: boolean; details?: unknown }[] = [];
  const comments = new Map<string, Record<string, unknown>>();
  const store: CommentStore = {
    async findAccount(platform, externalId) {
      const id = accounts[`${platform}:${externalId}`];
      return id ? { id, workspaceId: "ws1" } : null;
    },
    async accountToken() {
      return "token";
    },
    async findOrCreatePost(account, post) {
      const found = posts.find((p) => p.accountId === account.id && p.externalId === post.externalId);
      if (found) return { id: found.id, created: false };
      const id = `post${posts.length + 1}`;
      posts.push({ id, accountId: account.id, externalId: post.externalId, isAd: post.isAd });
      return { id, created: true };
    },
    async savePostDetails(postId, details) {
      posts.find((p) => p.id === postId)!.details = details;
    },
    async insertComment(postId, _ws, c: NormalisedComment) {
      if (comments.has(c.externalId)) return false;
      comments.set(c.externalId, { postId, text: c.text, hidden: false, deleted_at: null });
      return true;
    },
    async updateComment(externalId, changes) {
      const row = comments.get(externalId);
      if (!row) return false;
      Object.assign(row, changes);
      return true;
    },
  };
  return { store, posts, comments };
}

const graphPost = (async () =>
  new Response(JSON.stringify({ message: "New abayas", full_picture: "https://img/1.jpg", permalink_url: "https://fb/p/55" }))) as typeof fetch;

describe("storing comments", () => {
  const add = parseComments(feed(fbComment)).comments[0];

  test("the first comment on a post creates the post and reads what it is", async () => {
    const { store, posts, comments } = memoryStore();
    assert.equal(await processComment(store, add, graphPost), "stored");
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].details, { caption: "New abayas", thumbnailUrl: "https://img/1.jpg", permalink: "https://fb/p/55" });
    assert.equal(comments.get("55_700")?.text, "بكم هذا؟");
  });

  test("a second comment on the same post does not ask Meta again", async () => {
    const { store, posts } = memoryStore();
    let asked = 0;
    const counting = (async (...args: Parameters<typeof fetch>) => {
      asked++;
      return graphPost(...args);
    }) as typeof fetch;
    await processComment(store, add, counting);
    await processComment(store, { ...add, externalId: "55_702" }, counting);
    assert.equal(posts.length, 1);
    assert.equal(asked, 1);
  });

  test("a redelivered comment is stored once", async () => {
    const { store, comments } = memoryStore();
    await processComment(store, add, graphPost);
    assert.equal(await processComment(store, add, graphPost), "duplicate");
    assert.equal(comments.size, 1);
  });

  test("a post Meta will not describe still gets its comment", async () => {
    const { store, comments, posts } = memoryStore();
    const failing = (async () => { throw new Error("offline"); }) as typeof fetch;
    assert.equal(await processComment(store, add, failing), "stored");
    assert.equal(comments.size, 1);
    assert.equal(posts[0].details, undefined);
  });

  test("hide, unhide, edit and remove change the stored comment", async () => {
    const { store, comments } = memoryStore();
    await processComment(store, add, graphPost);
    assert.equal(await processComment(store, { ...add, verb: "hide" }, graphPost), "updated");
    assert.equal(comments.get("55_700")?.hidden, true);
    await processComment(store, { ...add, verb: "unhide" }, graphPost);
    assert.equal(comments.get("55_700")?.hidden, false);
    await processComment(store, { ...add, verb: "edited", text: "how much?" }, graphPost);
    assert.equal(comments.get("55_700")?.text, "how much?");
    await processComment(store, { ...add, verb: "remove" }, graphPost);
    assert.equal(comments.get("55_700")?.deleted_at, add.sentAt);
  });

  test("removing or hiding a comment we never had changes nothing", async () => {
    const { store, comments } = memoryStore();
    assert.equal(await processComment(store, { ...add, verb: "remove" }, graphPost), "unknown-comment");
    assert.equal(await processComment(store, { ...add, verb: "hide" }, graphPost), "unknown-comment");
    assert.equal(comments.size, 0);
  });

  test("an edit of a comment we never had is stored as it now reads", async () => {
    const { store, comments } = memoryStore();
    assert.equal(await processComment(store, { ...add, verb: "edited", text: "now" }, graphPost), "stored");
    assert.equal(comments.get("55_700")?.text, "now");
  });

  test("a comment for an account not connected here is not stored", async () => {
    const { store, comments } = memoryStore({});
    assert.equal(await processComment(store, add, graphPost), "unknown-account");
    assert.equal(comments.size, 0);
  });
});

describe("asking what a post is", () => {
  test("Instagram and Facebook are asked for their own fields", () => {
    assert.match(postRequest("instagram", "18000", "t"), /\/18000\?fields=caption,media_type,media_url,thumbnail_url,permalink&/);
    assert.match(postRequest("messenger", "111_55", "t"), /\/111_55\?fields=message,full_picture,permalink_url&/);
  });

  test("an Instagram video is shown by its thumbnail, a photo by itself", () => {
    assert.equal(readPost("instagram", { media_type: "VIDEO", media_url: "v.mp4", thumbnail_url: "t.jpg" })?.thumbnailUrl, "t.jpg");
    assert.equal(readPost("instagram", { media_type: "IMAGE", media_url: "p.jpg" })?.thumbnailUrl, "p.jpg");
  });

  test("an error is no answer", () => {
    assert.equal(readPost("messenger", { error: { code: 10 } }), null);
    assert.equal(readPost("messenger", null), null);
  });
});
