// Bringing an Instagram post's comments up to date with Instagram.
//
// Instagram's webhook reports new comments only: a comment deleted or hidden
// in the Instagram app sends nothing (seen on production, 13 December 2026).
// So when the seller opens an Instagram post, each comment we hold on it is
// asked after by its id, in batches. Settled with the owner on 13 December.
//
// Asked by id, not by listing the post's comments, because Meta does not say
// whether the list includes hidden ones; a hidden comment missing from it
// would read as deleted. Asked by id, a deleted comment answers "does not
// exist" (code 100, subcode 33) and a hidden one still answers. Anything else
// — a timeout, a token problem — changes nothing.
//
// Free of Deno-specific APIs so the same code runs under test.

import { GRAPH } from "../send-message/send.ts";

/** Meta's batch API takes at most 50 requests. */
export const SYNC_BATCH = 50;

/** The most comments asked after on one open: the newest, as the seller sees first. */
export const SYNC_MOST = 200;

export interface StoredComment {
  id: string;
  externalId: string;
  hidden: boolean;
}

export type Seen = { gone: true } | { hidden: boolean } | null;

/** One batch call per 50 comments. The token travels in the body. */
export function syncRequests(externalIds: string[], token: string): { url: string; init: RequestInit }[] {
  const requests = [];
  for (let i = 0; i < externalIds.length; i += SYNC_BATCH) {
    const batch = externalIds.slice(i, i + SYNC_BATCH).map((id) => ({
      method: "GET",
      relative_url: `${encodeURIComponent(id)}?fields=id,hidden`,
    }));
    requests.push({
      url: `${GRAPH}/`,
      init: {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ access_token: token, batch, include_headers: false }),
      },
    });
  }
  return requests;
}

/**
 * What Meta said about each comment of one batch, in the order asked. Null
 * where the answer says nothing certain.
 */
export function readSyncAnswer(asked: string[], body: unknown): Map<string, Seen> {
  const seen = new Map<string, Seen>();
  const answers = Array.isArray(body) ? body : [];
  asked.forEach((id, i) => {
    const answer = answers[i] as { code?: number; body?: string } | null | undefined;
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = answer?.body ? JSON.parse(answer.body) : null;
    } catch {
      parsed = null;
    }
    const error = parsed?.error as { code?: number; error_subcode?: number } | undefined;
    if (error) {
      seen.set(id, error.code === 100 && error.error_subcode === 33 ? { gone: true } : null);
    } else if (answer?.code === 200 && typeof parsed?.hidden === "boolean") {
      seen.set(id, { hidden: parsed.hidden });
    } else {
      seen.set(id, null);
    }
  });
  return seen;
}

/** The rows to mark deleted, and the rows whose hidden state is wrong. */
export function syncChanges(
  stored: StoredComment[],
  seen: Map<string, Seen>,
): { deleted: string[]; hidden: { id: string; hidden: boolean }[] } {
  const deleted: string[] = [];
  const hidden: { id: string; hidden: boolean }[] = [];
  for (const row of stored) {
    const s = seen.get(row.externalId);
    if (!s) continue;
    if ("gone" in s) deleted.push(row.id);
    else if (s.hidden !== row.hidden) hidden.push({ id: row.id, hidden: s.hidden });
  }
  return { deleted, hidden };
}
