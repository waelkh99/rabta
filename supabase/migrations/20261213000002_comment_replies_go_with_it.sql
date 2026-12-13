-- A deleted comment takes its replies with it.
--
-- Facebook and Instagram remove a comment's replies when the comment is
-- deleted, but report only the comment itself as removed. Inboxara marked that
-- one row and left the replies, so the seller's own reply to a comment that no
-- longer exists stayed on the Comments screen (owner, 13 December).
--
-- Done in the database so both routes are covered: a delete from Inboxara
-- (comment-action) and one reported by Meta (the webhook's `remove`). A reply
-- that arrives after its comment was deleted — a late redelivery — is stored
-- already deleted, for the same reason.

create function comments_delete_replies()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  update comments
     set deleted_at = new.deleted_at
   where parent_external_id = new.external_id
     and deleted_at is null;
  return null;
end;
$$;

create trigger comments_delete_replies
  after update of deleted_at on comments
  for each row
  when (old.deleted_at is null and new.deleted_at is not null)
  execute function comments_delete_replies();

create function comments_reply_to_deleted()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.parent_external_id is not null and new.deleted_at is null then
    select deleted_at into new.deleted_at
      from comments
     where external_id = new.parent_external_id and deleted_at is not null;
  end if;
  return new;
end;
$$;

create trigger comments_reply_to_deleted
  before insert on comments
  for each row
  execute function comments_reply_to_deleted();

revoke execute on function comments_delete_replies() from public, anon, authenticated;
revoke execute on function comments_reply_to_deleted() from public, anon, authenticated;

-- What this fixes, already on production: replies left behind by comments
-- deleted before this migration.
update comments r
   set deleted_at = p.deleted_at
  from comments p
 where r.parent_external_id = p.external_id
   and p.deleted_at is not null
   and r.deleted_at is null;
