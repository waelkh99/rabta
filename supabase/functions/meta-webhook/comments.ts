// Storing comments from the webhook. The parsing is in parse.ts
// (parseComments); this decides what each one does to the stored rows.
//
// Comments never reach the assistant — settled with the owner on 6 December
// 2026. A comment is public, and the first version leaves every answer to the
// seller.
//
// Free of Deno-specific APIs so the same code runs under test.

import type { NormalisedComment } from "./parse.ts";
import type { AccountRef } from "./process.ts";

const GRAPH = "https://graph.facebook.com/v26.0";

export interface PostDetails {
  caption: string | null;
  thumbnailUrl: string | null;
  permalink: string | null;
}

export interface CommentStore {
  findAccount(platform: "messenger" | "instagram", externalId: string): Promise<AccountRef | null>;
  accountToken(accountId: string): Promise<string | null>;
  /** The post's id, creating the row if this is its first comment. */
  findOrCreatePost(
    account: AccountRef,
    post: { externalId: string; isAd: boolean; adTitle: string | null },
  ): Promise<{ id: string; created: boolean }>;
  savePostDetails(postId: string, details: PostDetails): Promise<void>;
  /** Must not raise on a duplicate external id. Returns whether a row was inserted. */
  insertComment(postId: string, workspaceId: string, comment: NormalisedComment): Promise<boolean>;
  /** Returns whether a row was there to change. */
  updateComment(
    externalId: string,
    changes: { text?: string | null; hidden?: boolean; deleted_at?: string },
  ): Promise<boolean>;
}

export type CommentOutcome = "stored" | "duplicate" | "updated" | "unknown-account" | "unknown-comment";

export async function processComment(
  store: CommentStore,
  comment: NormalisedComment,
  fetcher: typeof fetch = fetch,
): Promise<CommentOutcome> {
  const account = await store.findAccount(comment.platform, comment.accountExternalId);
  if (!account) return "unknown-account";

  // Changes to a comment we hold. One we never stored (it predates the
  // connection, or its "add" was lost) has nothing on screen to change.
  if (comment.verb === "remove") {
    return await store.updateComment(comment.externalId, { deleted_at: comment.sentAt })
      ? "updated"
      : "unknown-comment";
  }
  if (comment.verb === "hide" || comment.verb === "unhide") {
    return await store.updateComment(comment.externalId, { hidden: comment.verb === "hide" })
      ? "updated"
      : "unknown-comment";
  }
  if (comment.verb === "edited") {
    if (await store.updateComment(comment.externalId, { text: comment.text })) return "updated";
    // An edit of a comment we never saw still says what it now reads: store it.
  }

  const post = await store.findOrCreatePost(account, {
    externalId: comment.postExternalId,
    isAd: comment.isAd,
    adTitle: comment.adTitle,
  });

  // What the post is, asked once, when its first comment arrives. Not allowed
  // to cost the comment: a post without its picture is still a post.
  if (post.created) {
    try {
      const details = await fetchPostDetails(store, account, comment, fetcher);
      if (details) await store.savePostDetails(post.id, details);
    } catch {
      // The post is shown without its caption and picture.
    }
  }

  return await store.insertComment(post.id, account.workspaceId, comment) ? "stored" : "duplicate";
}

async function fetchPostDetails(
  store: CommentStore,
  account: AccountRef,
  comment: NormalisedComment,
  fetcher: typeof fetch,
): Promise<PostDetails | null> {
  const token = await store.accountToken(account.id);
  if (!token) return null;
  const answer = await fetcher(postRequest(comment.platform, comment.postExternalId, token)).then((r) => r.json());
  return readPost(comment.platform, answer);
}

/** Where to ask what a post is. Instagram and Facebook name the same things differently. */
export function postRequest(platform: "messenger" | "instagram", postId: string, token: string): string {
  const fields = platform === "instagram"
    ? "caption,media_type,media_url,thumbnail_url,permalink"
    : "message,full_picture,permalink_url";
  return `${GRAPH}/${encodeURIComponent(postId)}?fields=${fields}&access_token=${encodeURIComponent(token)}`;
}

/** What Meta said about the post, or null if it said nothing usable. */
export function readPost(platform: "messenger" | "instagram", body: unknown): PostDetails | null {
  const a = body as Record<string, unknown> | null;
  if (!a || typeof a !== "object" || a.error) return null;
  if (platform === "instagram") {
    // A video's media_url is the video; its picture is thumbnail_url.
    const thumbnail = a.media_type === "VIDEO" ? text(a.thumbnail_url) : text(a.media_url) ?? text(a.thumbnail_url);
    return { caption: text(a.caption), thumbnailUrl: thumbnail, permalink: text(a.permalink) };
  }
  return { caption: text(a.message), thumbnailUrl: text(a.full_picture), permalink: text(a.permalink_url) };
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

// ---------------------------------------------------------------------------
// The store, on Supabase
// ---------------------------------------------------------------------------

// deno-lint-ignore no-explicit-any
type Client = any;

export function createCommentStore(supabase: Client): CommentStore {
  return {
    async findAccount(platform, externalId) {
      const { data } = await supabase
        .from("connected_accounts")
        .select("id, workspace_id")
        .eq("platform", platform)
        .eq("external_id", externalId)
        .maybeSingle();
      return data ? { id: data.id, workspaceId: data.workspace_id } : null;
    },

    async accountToken(accountId) {
      const { data } = await supabase
        .from("account_tokens")
        .select("access_token")
        .eq("account_id", accountId)
        .maybeSingle();
      return data?.access_token ?? null;
    },

    async findOrCreatePost(account, post) {
      const { data: found, error: findError } = await supabase
        .from("posts")
        .select("id")
        .eq("account_id", account.id)
        .eq("external_id", post.externalId)
        .maybeSingle();
      if (findError) throw findError;
      if (found) return { id: found.id, created: false };

      // Two comments on a new post can arrive together; the second insert
      // collides on (account_id, external_id) and reads the first one's row.
      const { data: inserted } = await supabase
        .from("posts")
        .upsert(
          {
            account_id: account.id,
            workspace_id: account.workspaceId,
            external_id: post.externalId,
            is_ad: post.isAd,
            ad_title: post.adTitle,
          },
          { onConflict: "account_id,external_id", ignoreDuplicates: true },
        )
        .select("id");
      if (inserted?.length) return { id: inserted[0].id, created: true };

      const { data: again, error } = await supabase
        .from("posts")
        .select("id")
        .eq("account_id", account.id)
        .eq("external_id", post.externalId)
        .single();
      if (error) throw error;
      return { id: again.id, created: false };
    },

    async savePostDetails(postId, details) {
      const { error } = await supabase
        .from("posts")
        .update({
          caption: details.caption,
          thumbnail_url: details.thumbnailUrl,
          permalink: details.permalink,
        })
        .eq("id", postId);
      if (error) throw error;
    },

    async insertComment(postId, workspaceId, c) {
      const { data, error } = await supabase
        .from("comments")
        .upsert(
          {
            post_id: postId,
            workspace_id: workspaceId,
            external_id: c.externalId,
            parent_external_id: c.parentExternalId,
            author_external_id: c.authorExternalId,
            author_name: c.authorName,
            from_shop: c.fromShop,
            text: c.text,
            attachment_url: c.attachmentUrl,
            sent_at: c.sentAt,
          },
          { onConflict: "external_id", ignoreDuplicates: true },
        )
        .select("id");
      if (error) throw error;
      return (data?.length ?? 0) > 0;
    },

    async updateComment(externalId, changes) {
      const { data, error } = await supabase
        .from("comments")
        .update(changes)
        .eq("external_id", externalId)
        .select("id");
      if (error) throw error;
      return (data?.length ?? 0) > 0;
    },
  };
}
