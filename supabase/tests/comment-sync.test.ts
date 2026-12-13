// Bringing an Instagram post's comments up to date: functions/comment-action/sync.ts.

import { strict as assert } from "node:assert";
import { describe, test } from "node:test";

import {
  readSyncAnswer,
  type Seen,
  SYNC_BATCH,
  syncChanges,
  syncRequests,
} from "../functions/comment-action/sync.ts";

const ok = (id: string, hidden: boolean) => ({ code: 200, body: JSON.stringify({ id, hidden }) });
const gone = { code: 400, body: JSON.stringify({ error: { code: 100, error_subcode: 33, message: "does not exist" } }) };

describe("asking Instagram", () => {
  test("one batch call per 50 comments, each comment asked by id", () => {
    const ids = Array.from({ length: 120 }, (_, i) => `c${i}`);
    const requests = syncRequests(ids, "TOKEN");
    assert.equal(requests.length, 3);
    const first = JSON.parse(String(requests[0].init.body));
    assert.equal(first.access_token, "TOKEN");
    assert.equal(first.batch.length, SYNC_BATCH);
    assert.deepEqual(first.batch[0], { method: "GET", relative_url: "c0?fields=id,hidden" });
    assert.equal(JSON.parse(String(requests[2].init.body)).batch.length, 20);
    assert.equal(requests[0].init.method, "POST");
    assert.ok(!requests[0].url.includes("TOKEN"));
  });
});

describe("reading the answer", () => {
  test("a deleted comment is gone; a hidden one still answers", () => {
    const seen = readSyncAnswer(["a", "b", "c"], [ok("a", false), gone, ok("c", true)]);
    assert.deepEqual(seen.get("a"), { hidden: false });
    assert.deepEqual(seen.get("b"), { gone: true });
    assert.deepEqual(seen.get("c"), { hidden: true });
  });

  test("any other failure says nothing", () => {
    const tokenDead = { code: 400, body: JSON.stringify({ error: { code: 190, message: "expired" } }) };
    const otherError = { code: 400, body: JSON.stringify({ error: { code: 100, message: "bad field" } }) };
    const seen = readSyncAnswer(
      ["a", "b", "c", "d", "e"],
      [tokenDead, otherError, null, { code: 200, body: "not json" }],
    );
    for (const id of ["a", "b", "c", "d", "e"]) assert.equal(seen.get(id), null, id);
  });

  test("an answer that is not a list says nothing", () => {
    const seen = readSyncAnswer(["a"], { error: { code: 100, error_subcode: 33 } });
    assert.equal(seen.get("a"), null);
  });
});

describe("what changes", () => {
  const stored = [
    { id: "r1", externalId: "a", hidden: false },
    { id: "r2", externalId: "b", hidden: false },
    { id: "r3", externalId: "c", hidden: false },
    { id: "r4", externalId: "d", hidden: true },
    { id: "r5", externalId: "e", hidden: false },
  ];

  test("gone is deleted, a changed hidden state is corrected, unknown is left alone", () => {
    const seen = new Map<string, Seen>([
      ["a", { hidden: false }],
      ["b", { gone: true }],
      ["c", { hidden: true }],
      ["d", { hidden: false }],
      ["e", null],
    ]);
    assert.deepEqual(syncChanges(stored, seen), {
      deleted: ["r2"],
      hidden: [{ id: "r3", hidden: true }, { id: "r4", hidden: false }],
    });
  });

  test("a hidden comment is never taken for deleted", () => {
    const seen = readSyncAnswer(["d"], [ok("d", true)]);
    assert.deepEqual(syncChanges(stored, seen), { deleted: [], hidden: [] });
  });
});
