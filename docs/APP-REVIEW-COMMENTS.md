# App Review: comments

**Draft, 6 December 2026. Not submitted.** Submit after comments work end to end
on staging with the owner's own Page and Instagram account, and after the
screencasts are recorded from production. Copy each block into the matching
field of Meta's form.

**Submit exactly these three.** Everything else Inboxara uses was approved on
17 November (`docs/APP-REVIEW-MESSAGING.md`).

---

## `pages_read_user_content`

**How Inboxara uses it.** Inboxara is a customer inbox for businesses that sell
through their Facebook Page. Businesses connect their own Page, and Inboxara
receives the comments people write on that Page's posts and ads through the
Page `feed` webhook. The comments are shown to the business on a Comments
screen, grouped by post, so it can answer customers' questions such as prices
and availability. Inboxara reads only comments on the connected Page's own
posts and ads, and keeps only posts that have comments.

**Screencast:** connect a Page, comment on one of its posts from another
account, and show the comment arriving on Inboxara's Comments screen.

## `pages_manage_engagement`

**How Inboxara uses it.** From the Comments screen, the business replies to a
comment on its own Page's post or ad (`POST /{comment-id}/comments`), hides or
shows it again (`is_hidden`), deletes it after confirming, and likes it
(`POST /{comment-id}/likes`). Every action is taken by a person at the
business. Nothing is automated.

**Screencast:** reply to the comment, hide it, show it again, like it, and
delete a second comment. Show each result on Facebook itself.

## `instagram_manage_comments`

**How Inboxara uses it.** Businesses connect the Instagram professional account
linked to their Page. Inboxara receives comments on that account's posts and
ads through the Instagram `comments` webhook and shows them on the Comments
screen. From there a person at the business replies
(`POST /{ig-comment-id}/replies`), hides or shows the comment (`hide`), or
deletes it. Nothing is automated.

**Screencast:** comment on an Instagram post from another account, show it
arriving, reply, hide, show again, and delete. Show each result in Instagram.

## Private replies

Private replies use `pages_messaging` and `instagram_manage_messages`, which are
already approved. Show one in the Facebook screencast anyway: the business
sends a private message from a comment, and the conversation opens in
Inboxara's inbox.

## Reviewer instructions

As in `docs/APP-REVIEW-MESSAGING.md`: the demo shop login (password in
`supabase/.env.prod`, never in this file), and an offer to add the reviewer's
own account as a Tester.
