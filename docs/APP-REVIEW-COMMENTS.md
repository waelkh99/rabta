# App Review: comments

**Submitted 14 December 2026** by the owner, all three permissions in one
submission. **Ready to submit, 13 December 2026.** All three permissions were tested end to
end on production that day: Facebook (a photo post on Rabta App) and Instagram
(a post on djangus_w) — a comment arriving, public reply, like (Facebook),
hide and show, private reply, delete. What is left is recording and the form.

**Submit exactly these three, in one submission.** Everything else Inboxara
uses was approved on 17 November (`docs/APP-REVIEW-MESSAGING.md`).

| Permission | Recording |
| --- | --- |
| `pages_read_user_content` | `comment arriving (trimmed).mp4` (23 s) |
| `pages_manage_engagement` | `FB comment permission recording.mp4` |
| `instagram_manage_comments` | `IG recording .mp4` (2:25) |

**Recorded 13–14 December** and reviewed (files on the owner's Desktop).

---

## Before recording

- inboxara.app signed in as the **demo shop** (it holds Rabta App and
  djangus_w), Inboxara in **English** — reviewers read English. Browser at a
  normal desktop size, other tabs and notifications closed.
- ~~**Remove the made-up Layali Boutique comments**~~ **done 13 December** — from the demo shop first
  (`delete from posts where external_id like 'demo-post-%'` on production;
  comments go with them). Their accounts have no Meta connection, so a
  reviewer pressing an action on one is told to reconnect — which reads as a
  broken feature.
- **A customer for each platform**, on a phone or a second browser window:
  - Facebook: the owner's own account (Wael K. Saleh) works.
  - Instagram: **wal.kh.saleh99**, which **follows djangus_w** — otherwise the
    private reply lands in Message requests, off camera.
- A fresh post on each account to comment on, so nothing old is on screen.

## Recording 1 — Facebook comments (about 2½ minutes)

1. **Connect.** Menu → Accounts → **Connect with Meta**. Continue through
   Meta's dialog, choose **Rabta App**, and pause on the permissions screen so
   the comment permissions are readable. Confirm. Back in Inboxara, Rabta App
   is listed.
2. **A comment arrives.** As the customer, comment on the Rabta App post
   ("How much is this?").
3. In Inboxara: menu → **Comments**. The post is listed with the Facebook
   mark; open it. The header says **Facebook post**, and the comment is there
   with the customer's name.
4. **Reply** under the comment, type an answer, send. Show it under the
   comment on Facebook.
5. **Like.** It turns to "Liked". Show the like on Facebook.
6. **Hide.** ⋯ → Hide. The comment fades and says who can still see it. Show
   the post in a **logged-out window**: the comment is gone. Then ⋯ → **Show**
   and refresh the logged-out window: it is back.
7. **Private message.** Type a message, send. Show it arriving in the
   customer's Messenger.
8. In Inboxara, **Open conversation**: it is in the inbox like any other.
9. **Delete.** Have the customer write a second comment; ⋯ → Delete →
   confirm. Show it gone from Facebook.

## Recording 2 — Instagram comments (about 2 minutes)

1. As **wal.kh.saleh99**, comment on the djangus_w post.
2. In Inboxara: menu → **Comments** → the post with the Instagram mark
   (header: **Instagram post**). The comment is there.
3. **Reply**, send. Show the reply under the comment in Instagram.
4. **Hide** (⋯ → Hide), then **Show**. Instagram keeps a hidden comment
   visible to its author, so show it from djangus_w's side of the post.
5. **Private message**, send. Show it arriving in wal.kh.saleh99's Instagram
   messages, and the conversation opening in Inboxara's inbox.
6. **Delete** a second comment (⋯ → Delete → confirm). Show it gone in
   Instagram.

Instagram has no Like: its API does not allow liking a comment, so the button
is not drawn.

---

## The form — one block per permission

### `pages_read_user_content`

> Inboxara is a customer inbox for businesses that sell through their own
> Facebook Page. A business connects its Page, and Inboxara receives the
> comments people write on that Page's posts and ads through the Page `feed`
> webhook. The comments appear on a Comments screen, grouped by post, so the
> business can answer customers' questions — prices, sizes, delivery — from
> the same place as its messages. Inboxara reads only comments on the
> connected Page's own posts and ads, and stores only posts that have
> comments. Today every action is taken by a person at the business from the Comments screen.

### `pages_manage_engagement`

> From Inboxara's Comments screen, a person at the business acts on comments
> on its own Page's posts and ads: replies publicly (`POST /{comment-id}/comments`),
> likes (`POST /{comment-id}/likes`), hides and shows again (`is_hidden`), and
> deletes after confirming (`DELETE /{comment-id}`). Today every action is
> taken by a person at the business from the Comments screen.

### `instagram_manage_comments`

> A business connects the Instagram professional account linked to its Page.
> Inboxara receives comments on that account's posts and ads through the
> Instagram `comments` webhook and shows them on the same Comments screen.
> From there a person at the business replies (`POST /{ig-comment-id}/replies`),
> hides and shows again (`hide`), deletes, or sends the commenter one private
> message (a private reply, `POST /{page-id}/messages` with the comment id).
> Today every action is taken by a person at the business from the Comments screen.

Private replies also use `pages_messaging` and `instagram_manage_messages`,
already approved; both recordings show one anyway.

## Instructions for the reviewer

> Inboxara is a web app at https://inboxara.app. Sign in with the account
> below. It is a shop with a Facebook Page (Rabta App) and an Instagram
> professional account (djangus_w) connected; both are listed under the menu
> → Accounts.
>
> Comments are under the menu → Comments, grouped by post ("By post") or as
> one list ("Newest comments"). Open a post to see its comments; under each
> are Reply, Like (Facebook), Private message, and a ⋯ menu with Hide and
> Delete. Your replies appear under the comment they answer.
>
> To see a comment arrive, comment on a post on the Rabta App Facebook Page or
> on djangus_w on Instagram. The recordings show every action reaching
> Facebook and Instagram.
>
> The interface is in Arabic and English; the switch is at the top of the
> inbox.
>
> Email: demo@rabta.chat
> Password: _(DEMO_PASSWORD in `supabase/.env.prod` — paste it into the form,
> never into this file; the repository is public)_

## After approval

Comments from any customer reach every seller's Comments screen. Watch the
first ones: an ad comment's `promotion_status`, and Instagram ad comments,
which Meta says can arrive twice (stored once, by `external_id`).
