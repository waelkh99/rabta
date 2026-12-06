-- Comments on a seller's Facebook and Instagram posts and ads.
--
-- Asked for by the owner on 30 November 2026 and settled on 6 December
-- (DECISIONS.md): a Comments screen of its own, grouped by post, where the
-- seller replies in public or in private, hides, deletes, and likes
-- (Facebook only). The assistant does not touch comments.
--
-- A post is stored only once a comment arrives on it: this is not a copy of
-- the seller's feed, it is the list of posts people are talking on.
--
-- Clients only read. Every change — a reply, a hide, a delete — goes through
-- the comment-action function, because each one is a call to Meta with the
-- account's token, which no client may hold.

-- ---------------------------------------------------------------------------
-- Posts
-- ---------------------------------------------------------------------------

create table posts (
  id               uuid primary key default gen_random_uuid(),
  account_id       uuid not null references connected_accounts (id) on delete cascade,
  -- Denormalised from the account so row level security needs no join, as on
  -- conversations.
  workspace_id     uuid not null references workspaces (id) on delete cascade,

  -- Meta's id: the Facebook post id (page_post) or the Instagram media id.
  external_id      text not null,

  -- Comments on ads arrive like any other; the seller is told which ones were.
  is_ad            boolean not null default false,
  ad_title         text,

  -- Read from Graph the first time a comment arrives on the post. Null when
  -- that read failed; the screen then shows the post without them.
  caption          text,
  thumbnail_url    text,
  permalink        text,

  -- Kept in step with the comments by the trigger below.
  last_comment_at  timestamptz,
  comment_count    integer not null default 0,

  created_at       timestamptz not null default now(),

  unique (account_id, external_id)
);

create index posts_workspace_recent_idx on posts (workspace_id, last_comment_at desc);

-- ---------------------------------------------------------------------------
-- Comments
-- ---------------------------------------------------------------------------

create table comments (
  id                  uuid primary key default gen_random_uuid(),
  post_id             uuid not null references posts (id) on delete cascade,
  workspace_id        uuid not null references workspaces (id) on delete cascade,

  -- Meta's comment id. Unique, so a redelivered webhook — and Instagram sends
  -- ad comments twice — collides here rather than being stored again.
  external_id         text not null unique,

  -- The comment this one answers, when it is a reply. Meta's id rather than
  -- ours, because a reply can arrive before the comment it answers.
  parent_external_id  text,

  author_external_id  text,
  author_name         text,

  -- Written by the Page or Instagram account itself: from Inboxara, or from
  -- Meta's own apps.
  from_shop           boolean not null default false,

  text                text,
  attachment_url      text,
  sent_at             timestamptz not null,

  hidden              boolean not null default false,
  liked               boolean not null default false,
  -- Removed on Meta, by the seller or the customer. Kept as a row so a late
  -- redelivery of the original cannot bring it back.
  deleted_at          timestamptz,

  -- The one private reply Meta allows per comment, and where it went.
  private_reply_conversation_id uuid references conversations (id) on delete set null,
  private_reply_at    timestamptz,

  created_at          timestamptz not null default now()
);

create index comments_post_idx on comments (post_id, sent_at);
create index comments_workspace_recent_idx on comments (workspace_id, sent_at desc);
create index comments_private_reply_idx on comments (private_reply_conversation_id);

-- Keep the post's summary in step with its comments, the same way the
-- conversation summary follows its messages: however the row arrived.
create function comments_refresh_post()
returns trigger
language plpgsql
as $$
begin
  update posts p
     set comment_count = (
           select count(*) from comments c
            where c.post_id = new.post_id and c.deleted_at is null and not c.from_shop
         ),
         last_comment_at = (
           select max(c.sent_at) from comments c
            where c.post_id = new.post_id and c.deleted_at is null and not c.from_shop
         )
   where p.id = new.post_id;
  return null;
end;
$$;

create trigger comments_refresh_post
  after insert or update of deleted_at, from_shop, sent_at on comments
  for each row
  execute function comments_refresh_post();

-- ---------------------------------------------------------------------------
-- Row level security: read only, the seller's own shop
-- ---------------------------------------------------------------------------

alter table posts    enable row level security;
alter table comments enable row level security;

create policy posts_owner on posts
  for select using (
    workspace_id in (select id from workspaces where owner_id = (select auth.uid()))
  );

create policy comments_owner on comments
  for select using (
    workspace_id in (select id from workspaces where owner_id = (select auth.uid()))
  );

-- ---------------------------------------------------------------------------
-- Realtime, as a signal to refresh, as the inbox uses it
-- ---------------------------------------------------------------------------

alter publication supabase_realtime add table comments;

-- ---------------------------------------------------------------------------
-- A Page's posts and comments move with it, like its conversations
-- (20261117000001). Same function, two more tables.
-- ---------------------------------------------------------------------------

create or replace function move_account_conversations()
returns trigger
language plpgsql
as $$
begin
  update conversations
     set workspace_id = new.workspace_id
   where account_id = new.id
     and workspace_id is distinct from new.workspace_id;

  update messages
     set workspace_id = new.workspace_id
   where conversation_id in (select id from conversations where account_id = new.id)
     and workspace_id is distinct from new.workspace_id;

  update posts
     set workspace_id = new.workspace_id
   where account_id = new.id
     and workspace_id is distinct from new.workspace_id;

  update comments
     set workspace_id = new.workspace_id
   where post_id in (select id from posts where account_id = new.id)
     and workspace_id is distinct from new.workspace_id;

  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- What each connection was granted
-- ---------------------------------------------------------------------------
-- Accounts connected before comments existed were never asked for the
-- comment permissions. Recorded at connect, from debug_token, so the Comments
-- screen can tell the seller which account to connect again, rather than
-- showing an empty list that looks like nobody comments.
-- Null: connected before this column existed, which means "not granted".

alter table connected_accounts add column granted_scopes text[];
