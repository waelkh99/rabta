// A WhatsApp reply accepted by Meta and then not delivered.
// Migration 20261213000001; the problem it fixes is described there.

import { strict as assert } from "node:assert";
import { after, before, describe, test } from "node:test";

import {
  addMessage,
  connectAccount,
  createSeller,
  freshDb,
  startConversation,
  type TestDb,
} from "./helpers/db.ts";

describe("a reply WhatsApp did not deliver", () => {
  let db: TestDb;
  let seller: { userId: string; workspaceId: string };
  let account: string;
  let n = 0;

  before(async () => {
    db = await freshDb();
    seller = await createSeller(db, "shop@example.test");
    account = await connectAccount(db, seller.workspaceId, "whatsapp", "phone_1");
  });
  after(async () => await db.close());

  /** A conversation where the customer asked and the seller replied. */
  async function answered() {
    const id = await startConversation(db, seller.workspaceId, account, `9627900000${n++}`);
    await addMessage(db, id, seller.workspaceId, {
      mid: `wamid.ask_${id}`, direction: "inbound", text: "بكم؟", sentAt: "2026-12-13T10:00:00Z",
    });
    await addMessage(db, id, seller.workspaceId, {
      mid: `wamid.reply_${id}`, direction: "outbound", text: "15 دينار", sentAt: "2026-12-13T10:01:00Z",
    });
    return id;
  }

  const mark = async (mid: string, reason: string) =>
    (await db.sql("select mark_reply_failed($1, $2) as found", [mid, reason]))[0].found as boolean;

  const state = async (id: string) =>
    (await db.sql(
      `select c.reply_failed, m.failed_reason
         from conversations c join messages m on m.conversation_id = c.id
        where c.id = $1 and m.direction = 'outbound'
        order by m.sent_at desc limit 1`,
      [id],
    ))[0];

  test("marks the message and the conversation", async () => {
    const id = await answered();
    assert.equal(await mark(`wamid.reply_${id}`, "payment_needed"), true);
    assert.deepEqual(await state(id), { reply_failed: "payment_needed", failed_reason: "payment_needed" });
  });

  test("the seller sees both marks through their own session", async () => {
    const id = await answered();
    await mark(`wamid.reply_${id}`, "payment_needed");
    const rows = await db.asUser(seller.userId, () =>
      db.sql(
        `select c.reply_failed, m.failed_reason from conversations c
           join messages m on m.conversation_id = c.id
          where c.id = $1 and m.direction = 'outbound'`,
        [id],
      )
    );
    assert.deepEqual(rows, [{ reply_failed: "payment_needed", failed_reason: "payment_needed" }]);
  });

  test("a new reply clears the conversation's mark, and the failed bubble keeps its own", async () => {
    const id = await answered();
    await mark(`wamid.reply_${id}`, "payment_needed");
    await addMessage(db, id, seller.workspaceId, {
      mid: `wamid.again_${id}`, direction: "outbound", text: "15 دينار", sentAt: "2026-12-13T10:05:00Z",
    });

    const [row] = await db.sql(
      `select c.reply_failed, m.failed_reason from conversations c
         join messages m on m.conversation_id = c.id where m.mid = $1`,
      [`wamid.reply_${id}`],
    );
    assert.deepEqual(row, { reply_failed: null, failed_reason: "payment_needed" });
  });

  test("a new message from the customer does not clear it", async () => {
    const id = await answered();
    await mark(`wamid.reply_${id}`, "rejected");
    await addMessage(db, id, seller.workspaceId, {
      mid: `wamid.again_${id}`, direction: "inbound", text: "؟", sentAt: "2026-12-13T10:05:00Z",
    });
    assert.equal((await state(id)).reply_failed, "rejected");
  });

  test("an older reply failing after a newer one went through leaves the conversation answered", async () => {
    const id = await answered();
    await addMessage(db, id, seller.workspaceId, {
      mid: `wamid.later_${id}`, direction: "outbound", text: "متوفر", sentAt: "2026-12-13T10:02:00Z",
    });
    assert.equal(await mark(`wamid.reply_${id}`, "rejected"), true);

    const [row] = await db.sql(
      `select c.reply_failed, m.failed_reason from conversations c
         join messages m on m.conversation_id = c.id where m.mid = $1`,
      [`wamid.reply_${id}`],
    );
    assert.deepEqual(row, { reply_failed: null, failed_reason: "rejected" });
  });

  test("an id we never stored, or a customer's message, is not marked", async () => {
    const id = await answered();
    assert.equal(await mark("wamid.never_stored", "rejected"), false);
    assert.equal(await mark(`wamid.ask_${id}`, "rejected"), false);
    assert.equal((await state(id)).reply_failed, null);
  });

  test("a seller cannot call it", async () => {
    const id = await answered();
    await assert.rejects(
      db.asUser(seller.userId, () =>
        db.sql("select mark_reply_failed($1, 'rejected')", [`wamid.reply_${id}`])
      ),
      /permission denied/,
    );
  });
});
