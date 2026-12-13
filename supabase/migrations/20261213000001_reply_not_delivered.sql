-- A reply that WhatsApp accepted and then did not deliver.
--
-- WhatsApp answers a send with a message id first and decides afterwards. A
-- reply it refuses at that later point — most often error 131042, no payment
-- method on the seller's WhatsApp account — reaches us only as a `failed`
-- status on the webhook. Until now those were skipped, so the seller saw the
-- reply as sent and the customer never received it.
--
-- Two marks, both a short code the client puts into words (payment_needed,
-- window_closed, rejected), never a sentence:
--
--   * on the message, so the bubble says it did not arrive and why;
--   * on the conversation, so it goes back to waiting for a reply. Its own
--     column rather than the assistant's escalation: a seller's own reply can
--     fail too, and "the assistant handed this over" would be untrue.
--
-- Any later reply clears the conversation's mark — the same rule as an
-- escalation. If that one fails as well, its own status sets it again.

alter table messages add column failed_reason text;

comment on column messages.failed_reason is
  'Set when Meta accepted this reply and later reported it undelivered: '
  'payment_needed, window_closed or rejected. Null on everything delivered or '
  'not yet reported. An unrecognised value must read as "not delivered".';

alter table conversations add column reply_failed text;

comment on column conversations.reply_failed is
  'The failed_reason of this conversation''s latest reply, while no later reply '
  'has been sent. Puts the conversation back among those waiting for a reply.';

-- Called by meta-webhook for each failed status. Returns false when no reply
-- has that id — one sent from the WhatsApp Business app, say, which is stored
-- only if Meta echoed it.
--
-- The conversation is marked only when the failed reply is still its latest
-- one: a seller who has already sent another reply that went through has
-- answered. The row is updated either way, so the open thread reloads through
-- the same realtime change as everything else and the bubble shows its mark.
create function mark_reply_failed(p_mid text, p_reason text)
returns boolean
language plpgsql
security definer set search_path = public
as $$
declare
  failed messages%rowtype;
begin
  update messages set failed_reason = p_reason
   where mid = p_mid and direction = 'outbound'
  returning * into failed;

  if not found then return false; end if;

  update conversations set
    reply_failed = case
                     when exists (
                       select 1 from messages later
                        where later.conversation_id = failed.conversation_id
                          and later.direction = 'outbound'
                          and later.sent_at > failed.sent_at
                          and later.failed_reason is null
                     )
                     then reply_failed
                     else p_reason
                   end
   where id = failed.conversation_id;

  return true;
end;
$$;

revoke execute on function mark_reply_failed(text, text) from public, anon, authenticated;

-- A new reply clears the mark.
create function clear_reply_failed()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  update conversations set reply_failed = null
   where id = new.conversation_id and reply_failed is not null;
  return new;
end;
$$;

revoke execute on function clear_reply_failed() from public, anon, authenticated;

create trigger messages_clear_reply_failed
  after insert on messages
  for each row
  when (new.direction = 'outbound')
  execute function clear_reply_failed();
