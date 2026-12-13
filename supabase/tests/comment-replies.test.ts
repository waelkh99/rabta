// A deleted comment takes its replies with it. Migration 20261213000002.

import { strict as assert } from "node:assert";
import { after, before, describe, test } from "node:test";

import { connectAccount, createSeller, freshDb, type TestDb } from "./helpers/db.ts";

describe("deleting a comment", () => {
  let db: TestDb;
  let shop: { userId: string; workspaceId: string };
  let post: string;

  before(async () => {
    db = await freshDb();
    shop = await createSeller(db, "replies@example.test");
    const page = await connectAccount(db, shop.workspaceId, "messenger", "page_r");
    [{ id: post }] = await db.sql(
      `insert into posts (account_id, workspace_id, external_id) values ($1, $2, 'page_r_post') returning id`,
      [page, shop.workspaceId],
    );
  });
  after(async () => await db.close());

  async function add(externalId: string, parent: string | null, fromShop = false) {
    await db.sql(
      `insert into comments (post_id, workspace_id, external_id, parent_external_id, text, sent_at, from_shop)
       values ($1, $2, $3, $4, 'x', '2026-12-13T19:10:00Z', $5)`,
      [post, shop.workspaceId, externalId, parent, fromShop],
    );
  }
  const deleted = async (externalId: string) =>
    (await db.sql("select deleted_at from comments where external_id = $1", [externalId]))[0].deleted_at;

  test("removes its replies, at the same moment, and leaves other comments alone", async () => {
    await add("c1", null);
    await add("c1_reply_shop", "c1", true);
    await add("c1_reply_customer", "c1");
    await add("c2", null);

    await db.sql("update comments set deleted_at = '2026-12-13T19:13:17Z' where external_id = 'c1'");

    assert.ok(await deleted("c1_reply_shop"), "the shop's reply goes");
    assert.ok(await deleted("c1_reply_customer"), "a customer's reply goes");
    assert.equal(
      new Date(await deleted("c1_reply_shop")).toISOString(),
      new Date(await deleted("c1")).toISOString(),
    );
    assert.equal(await deleted("c2"), null);
  });

  test("deleting a reply leaves the comment it answered", async () => {
    await add("c3", null);
    await add("c3_reply", "c3", true);
    await db.sql("update comments set deleted_at = now() where external_id = 'c3_reply'");
    assert.equal(await deleted("c3"), null);
  });

  test("a reply that arrives after its comment was deleted is stored deleted", async () => {
    await add("c4", null);
    await db.sql("update comments set deleted_at = now() where external_id = 'c4'");
    await add("c4_late_reply", "c4", true);
    assert.ok(await deleted("c4_late_reply"));

    await add("c5_reply_first", "c5_not_here_yet", true);
    assert.equal(await deleted("c5_reply_first"), null, "a parent we have not seen is not a deleted one");
  });

  test("the seller no longer sees the replies", async () => {
    await add("c6", null);
    await add("c6_reply", "c6", true);
    await db.sql("update comments set deleted_at = now() where external_id = 'c6'");
    const left = await db.asUser(shop.userId, () =>
      db.sql("select external_id from comments where external_id like 'c6%' and deleted_at is null")
    );
    assert.deepEqual(left, []);
  });
});
