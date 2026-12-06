// The posts and comments tables. Migration 20261206000001.

import { strict as assert } from "node:assert";
import { after, before, describe, test } from "node:test";

import { connectAccount, createSeller, freshDb, type TestDb } from "./helpers/db.ts";

async function addPost(db: TestDb, workspaceId: string, accountId: string, externalId: string) {
  const [row] = await db.sql(
    `insert into posts (account_id, workspace_id, external_id) values ($1, $2, $3) returning id`,
    [accountId, workspaceId, externalId],
  );
  return row.id as string;
}

async function addComment(
  db: TestDb,
  postId: string,
  workspaceId: string,
  externalId: string,
  sentAt: string,
  extra: { fromShop?: boolean } = {},
) {
  await db.sql(
    `insert into comments (post_id, workspace_id, external_id, text, sent_at, from_shop)
     values ($1, $2, $3, 'price?', $4, $5)`,
    [postId, workspaceId, externalId, sentAt, extra.fromShop ?? false],
  );
}

describe("comments schema", () => {
  let db: TestDb;
  before(async () => (db = await freshDb()));
  after(async () => await db.close());

  test("a seller sees their own shop's posts and comments, and nobody else's", async () => {
    const a = await createSeller(db, "comments-a@example.test");
    const b = await createSeller(db, "comments-b@example.test");
    const page = await connectAccount(db, a.workspaceId, "messenger", "page_a");
    const post = await addPost(db, a.workspaceId, page, "page_a_post1");
    await addComment(db, post, a.workspaceId, "c_a1", "2026-12-06T10:00:00Z");

    const mine = await db.asUser(a.userId, () => db.sql("select external_id from comments"));
    assert.deepEqual(mine, [{ external_id: "c_a1" }]);
    const theirs = await db.asUser(b.userId, () => db.sql("select external_id from comments"));
    assert.deepEqual(theirs, []);
    const theirPosts = await db.asUser(b.userId, () => db.sql("select id from posts"));
    assert.deepEqual(theirPosts, []);
  });

  test("a seller cannot write comments or posts directly", async () => {
    const a = await createSeller(db, "comments-write@example.test");
    const page = await connectAccount(db, a.workspaceId, "messenger", "page_w");
    const post = await addPost(db, a.workspaceId, page, "page_w_post1");
    await addComment(db, post, a.workspaceId, "c_w1", "2026-12-06T10:00:00Z");

    await db.asUser(a.userId, () => db.sql("update comments set hidden = true where external_id = 'c_w1'"));
    const [row] = await db.sql("select hidden from comments where external_id = 'c_w1'");
    assert.equal(row.hidden, false, "no update policy, so the update touches nothing");

    await assert.rejects(
      db.asUser(a.userId, () =>
        db.sql(
          `insert into comments (post_id, workspace_id, external_id, sent_at) values ($1, $2, 'c_forged', now())`,
          [post, a.workspaceId],
        )
      ),
    );
  });

  test("the same comment delivered twice is stored once", async () => {
    const a = await createSeller(db, "comments-dup@example.test");
    const page = await connectAccount(db, a.workspaceId, "instagram", "ig_dup");
    const post = await addPost(db, a.workspaceId, page, "media_dup");
    await addComment(db, post, a.workspaceId, "c_dup", "2026-12-06T10:00:00Z");
    await assert.rejects(addComment(db, post, a.workspaceId, "c_dup", "2026-12-06T10:00:00Z"));
  });

  test("the post counts customers' comments that are still there, and knows the latest", async () => {
    const a = await createSeller(db, "comments-count@example.test");
    const page = await connectAccount(db, a.workspaceId, "messenger", "page_count");
    const post = await addPost(db, a.workspaceId, page, "page_count_post");
    await addComment(db, post, a.workspaceId, "c1", "2026-12-06T10:00:00Z");
    await addComment(db, post, a.workspaceId, "c2", "2026-12-06T11:00:00Z");
    await addComment(db, post, a.workspaceId, "c_shop", "2026-12-06T12:00:00Z", { fromShop: true });

    let [p] = await db.sql("select comment_count, last_comment_at from posts where id = $1", [post]);
    assert.equal(p.comment_count, 2, "the shop's own reply is not counted");
    assert.equal(new Date(p.last_comment_at).toISOString(), "2026-12-06T11:00:00.000Z");

    await db.sql("update comments set deleted_at = now() where external_id = 'c2'");
    [p] = await db.sql("select comment_count, last_comment_at from posts where id = $1", [post]);
    assert.equal(p.comment_count, 1);
    assert.equal(new Date(p.last_comment_at).toISOString(), "2026-12-06T10:00:00.000Z");
  });

  test("a Page's posts and comments move with it to the shop that connects it", async () => {
    const a = await createSeller(db, "comments-move-a@example.test");
    const b = await createSeller(db, "comments-move-b@example.test");
    const page = await connectAccount(db, a.workspaceId, "messenger", "page_move");
    const post = await addPost(db, a.workspaceId, page, "page_move_post");
    await addComment(db, post, a.workspaceId, "c_move", "2026-12-06T10:00:00Z");

    await db.sql("update connected_accounts set workspace_id = $1 where id = $2", [b.workspaceId, page]);

    const seenByB = await db.asUser(b.userId, () => db.sql("select external_id from comments"));
    assert.deepEqual(seenByB, [{ external_id: "c_move" }]);
    const seenByA = await db.asUser(a.userId, () => db.sql("select external_id from comments"));
    assert.deepEqual(seenByA, []);
    const [p] = await db.sql("select workspace_id from posts where id = $1", [post]);
    assert.equal(p.workspace_id, b.workspaceId);
  });

  test("accounts record what they were granted", async () => {
    const a = await createSeller(db, "comments-scopes@example.test");
    const page = await connectAccount(db, a.workspaceId, "messenger", "page_scopes");
    const [before] = await db.sql("select granted_scopes from connected_accounts where id = $1", [page]);
    assert.equal(before.granted_scopes, null);
    await db.sql(
      "update connected_accounts set granted_scopes = $1 where id = $2",
      [["pages_messaging", "pages_manage_engagement"], page],
    );
    const [afterwards] = await db.sql("select granted_scopes from connected_accounts where id = $1", [page]);
    assert.deepEqual(afterwards.granted_scopes, ["pages_messaging", "pages_manage_engagement"]);
  });
});
