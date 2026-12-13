// Comments on the seller's Facebook and Instagram posts and ads.
//
// Settled with the owner on 6 December 2026 (DECISIONS.md): a screen of its
// own, grouped by post, with a switch to the newest comments across every
// post. The seller replies in public or in private, hides, deletes, and on
// Facebook likes. The assistant does not answer comments.
//
// A private reply opens a conversation in the inbox. "Open conversation" hands
// its id back to the inbox, which opens it.
//
// Like the inbox, realtime is a signal to read again, never a source of rows.

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../data.dart';
import '../strings.dart';
import '../theme.dart';
import '../widgets/platform_icon.dart';

enum CommentsView { byPost, newest }

/// Below this the list and the post take turns, as in the inbox.
const _twoPaneFrom = 760.0;
const _listWidth = 380.0;

class CommentsPage extends StatefulWidget {
  const CommentsPage({super.key, required this.inbox, this.onAccounts});

  final Inbox inbox;

  /// Where a seller whose account predates comments goes to connect again.
  final VoidCallback? onAccounts;

  @override
  State<CommentsPage> createState() => _CommentsPageState();
}

class _CommentsPageState extends State<CommentsPage> {
  CommentsView _view = CommentsView.byPost;
  List<Post>? _posts;
  List<Comment>? _newest;
  List<Account>? _accounts;
  Object? _failed;

  Post? _open;
  String? _focus;

  /// Bumped on every change, so the open post reads its comments again.
  int _revision = 0;

  RealtimeChannel? _channel;
  Timer? _settle;

  @override
  void initState() {
    super.initState();
    _load();
    _accountsLoad();
    final client = Supabase.instance.client;
    final token = client.auth.currentSession?.accessToken;
    if (token != null) client.realtime.setAuth(token);
    _channel = client
        .channel('comments')
        .onPostgresChanges(
          event: PostgresChangeEvent.all,
          schema: 'public',
          table: 'comments',
          // A burst of comments is one reload, not one each.
          callback: (_) {
            _settle?.cancel();
            _settle = Timer(const Duration(milliseconds: 400), _load);
          },
        )
        .subscribe();
  }

  @override
  void dispose() {
    _settle?.cancel();
    final channel = _channel;
    if (channel != null) Supabase.instance.client.removeChannel(channel);
    super.dispose();
  }

  Future<void> _accountsLoad() async {
    try {
      final accounts = await widget.inbox.accounts();
      if (mounted) setState(() => _accounts = accounts);
    } catch (_) {
      // No notice rather than a wrong one.
    }
  }

  Future<void> _load() async {
    try {
      final posts = await widget.inbox.posts();
      final newest = _view == CommentsView.newest ? await widget.inbox.newestComments() : _newest;
      if (!mounted) return;
      setState(() {
        _posts = posts;
        _newest = newest;
        _failed = null;
        _revision++;
        final open = _open;
        if (open != null) _open = reopened(open, posts);
      });
    } catch (error) {
      // A failed reload leaves what is on screen; only a first load shows it.
      if (mounted && _posts == null) setState(() => _failed = error);
    }
  }

  void _switch(CommentsView view) {
    setState(() => _view = view);
    if (view == CommentsView.newest) _load();
  }

  void _openPost(Post post, {String? focus}) {
    setState(() {
      _open = post;
      _focus = focus;
    });
    // Instagram tells us nothing of a comment deleted or hidden in its app.
    if (post.platform == 'instagram') {
      widget.inbox.syncPost(post.id).then((changed) {
        if (changed > 0 && mounted) _load();
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.rabta;
    final l = context.l;

    final missing = [
      for (final a in _accounts ?? const <Account>[])
        if (a.receiving && (a.platform == 'messenger' || a.platform == 'instagram') && !a.commentsAllowed)
          a.name ?? (a.platform == 'instagram' ? 'Instagram' : 'Facebook'),
    ];

    return Scaffold(
      backgroundColor: colors.ground,
      appBar: AppBar(
        title: Text(l.comments),
        shape: Border(bottom: BorderSide(color: colors.edge)),
      ),
      body: LayoutBuilder(
        builder: (context, constraints) {
          final wide = constraints.maxWidth >= _twoPaneFrom;
          final list = _List(
            view: _view,
            onView: _switch,
            posts: _posts,
            newest: _newest,
            failed: _failed,
            onRetry: _load,
            missing: missing,
            onAccounts: widget.onAccounts,
            openId: _open?.id,
            focusId: _open == null ? null : _focus,
            onPost: _openPost,
          );

          final post = _open;
          final thread = post == null
              ? null
              : _PostThread(
                  key: ValueKey(post.id),
                  inbox: widget.inbox,
                  post: post,
                  focus: _focus,
                  revision: _revision,
                  onChanged: _load,
                );

          if (!wide) {
            if (thread == null) return list;
            return PopScope(
              canPop: false,
              onPopInvokedWithResult: (didPop, _) {
                if (!didPop) setState(() => _open = null);
              },
              child: thread,
            );
          }

          return Row(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              SizedBox(width: _listWidth, child: list),
              VerticalDivider(width: 1, color: colors.edge),
              Expanded(
                child: thread ??
                    Center(
                      child: Text(
                        l.commentPickPost,
                        style: Style.preview.copyWith(color: colors.muted),
                      ),
                    ),
              ),
            ],
          );
        },
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

class _List extends StatelessWidget {
  const _List({
    required this.view,
    required this.onView,
    required this.posts,
    required this.newest,
    required this.failed,
    required this.onRetry,
    required this.missing,
    required this.onAccounts,
    required this.openId,
    required this.focusId,
    required this.onPost,
  });

  final CommentsView view;
  final ValueChanged<CommentsView> onView;
  final List<Post>? posts;
  final List<Comment>? newest;
  final Object? failed;
  final VoidCallback onRetry;
  final List<String> missing;
  final VoidCallback? onAccounts;
  final String? openId;

  /// The comment opened from the newest list. Only it is marked there, not
  /// every comment on the same post.
  final String? focusId;
  final void Function(Post, {String? focus}) onPost;

  @override
  Widget build(BuildContext context) {
    final colors = context.rabta;
    final l = context.l;

    Widget body;
    if (failed != null) {
      body = Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(l.commentsFailed, style: Style.preview.copyWith(color: colors.muted)),
            const SizedBox(height: 12),
            TextButton(onPressed: onRetry, child: Text(l.commentsRetry)),
          ],
        ),
      );
    } else if (posts == null || (view == CommentsView.newest && newest == null)) {
      body = Center(
        child: SizedBox(
          width: 18,
          height: 18,
          child: CircularProgressIndicator(strokeWidth: 1.6, color: colors.muted),
        ),
      );
    } else if (posts!.isEmpty) {
      body = Padding(
        padding: const EdgeInsets.all(28),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(l.commentsEmptyTitle, style: display(Style.heading.copyWith(color: colors.ink))),
            const SizedBox(height: 8),
            Text(l.commentsEmptyBody, style: Style.preview.copyWith(color: colors.muted)),
          ],
        ),
      );
    } else if (view == CommentsView.byPost) {
      body = ListView.separated(
        itemCount: posts!.length,
        separatorBuilder: (_, _) => Divider(height: 1, color: colors.line),
        itemBuilder: (context, i) {
          final p = posts![i];
          return _PostRow(post: p, selected: p.id == openId, onTap: () => onPost(p));
        },
      );
    } else {
      body = ListView.separated(
        itemCount: newest!.length,
        separatorBuilder: (_, _) => Divider(height: 1, color: colors.line),
        itemBuilder: (context, i) {
          final c = newest![i];
          return _NewestRow(
            comment: c,
            selected: c.id == focusId,
            onTap: () {
              final post = c.post;
              if (post != null) onPost(post, focus: c.id);
            },
          );
        },
      );
    }

    return Container(
      color: colors.surface,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 14, 16, 12),
            child: SegmentedButton<CommentsView>(
              segments: [
                ButtonSegment(value: CommentsView.byPost, label: Text(l.commentsByPost)),
                ButtonSegment(value: CommentsView.newest, label: Text(l.commentsNewest)),
              ],
              selected: {view},
              showSelectedIcon: false,
              onSelectionChanged: (s) => onView(s.first),
            ),
          ),
          if (missing.isNotEmpty)
            Container(
              margin: const EdgeInsets.fromLTRB(16, 0, 16, 12),
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: colors.saffronSoft,
                borderRadius: BorderRadius.circular(Radii.control),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    l.commentsReconnect(missing.map(ownDirection).join('، ')),
                    style: Style.preview.copyWith(color: colors.ink),
                  ),
                  if (onAccounts != null)
                    Align(
                      alignment: AlignmentDirectional.centerEnd,
                      child: TextButton(onPressed: onAccounts, child: Text(l.reconnectAction)),
                    ),
                ],
              ),
            ),
          Divider(height: 1, color: colors.edge),
          Expanded(child: body),
        ],
      ),
    );
  }
}

/// The post's picture, or the platform's mark where there is none.
class _Thumb extends StatelessWidget {
  const _Thumb({required this.post, this.size = 48});

  final Post post;
  final double size;

  @override
  Widget build(BuildContext context) {
    final colors = context.rabta;
    final fallback = Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        color: colors.ground,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: colors.line),
      ),
      alignment: Alignment.center,
      child: PlatformIcon(platform: _mark(post), size: size / 2.6),
    );
    final url = post.thumbnailUrl;
    final picture = url == null
        ? fallback
        : ClipRRect(
            borderRadius: BorderRadius.circular(10),
            child: Image.network(
              url,
              width: size,
              height: size,
              fit: BoxFit.cover,
              errorBuilder: (_, _, _) => fallback,
            ),
          );

    return SizedBox(
      width: size,
      height: size,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          picture,
          PositionedDirectional(bottom: -3, end: -4, child: PlatformBadge(platform: _mark(post))),
        ],
      ),
    );
  }
}

class _AdBadge extends StatelessWidget {
  const _AdBadge();

  @override
  Widget build(BuildContext context) {
    final colors = context.rabta;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 1),
      decoration: BoxDecoration(
        border: Border.all(color: colors.muted),
        borderRadius: BorderRadius.circular(6),
      ),
      child: Text(context.l.commentAd, style: Style.meta.copyWith(color: colors.muted)),
    );
  }
}

/// A line of someone else's words, in its own direction, lined up with the interface.
Widget _ownText(BuildContext context, String text, TextStyle style, {int? maxLines}) => Text(
      text,
      textDirection: directionOf(text),
      textAlign: Directionality.of(context) == TextDirection.rtl ? TextAlign.right : TextAlign.left,
      style: style,
      maxLines: maxLines,
      overflow: maxLines == null ? null : TextOverflow.ellipsis,
    );

class _PostRow extends StatelessWidget {
  const _PostRow({required this.post, required this.selected, required this.onTap});

  final Post post;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = context.rabta;
    final l = context.l;
    final title = post.title;

    return Material(
      color: selected ? colors.raised : colors.surface,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 13, 16, 13),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              _Thumb(post: post),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    title == null
                        ? Text(l.commentPostUntitled, style: Style.name.copyWith(color: colors.muted))
                        : _ownText(context, title, Style.name.copyWith(color: colors.ink), maxLines: 2),
                    const SizedBox(height: 6),
                    Row(
                      children: [
                        if (post.isAd) ...[const _AdBadge(), const SizedBox(width: 8)],
                        Text(
                          l.commentsCount(post.commentCount),
                          style: Style.meta.copyWith(color: colors.ink, fontWeight: FontWeight.w700),
                        ),
                        const Spacer(),
                        Text(waitedFor(context, post.lastCommentAt), style: Style.meta.copyWith(color: colors.muted)),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _NewestRow extends StatelessWidget {
  const _NewestRow({required this.comment, required this.selected, required this.onTap});

  final Comment comment;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = context.rabta;
    final l = context.l;
    final post = comment.post;
    final name = comment.authorName ?? l.commentSomeone;
    final postTitle = post?.title ?? l.commentPostUntitled;

    return Material(
      color: selected ? colors.raised : colors.surface,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 13, 16, 13),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (post != null) _Thumb(post: post, size: 40),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            name,
                            textDirection: nameLayout(context, name).direction,
                            textAlign: nameLayout(context, name).align,
                            style: Style.name.copyWith(color: colors.ink, fontWeight: FontWeight.w700),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        const SizedBox(width: 10),
                        Text(waitedFor(context, comment.sentAt), style: Style.meta.copyWith(color: colors.muted)),
                      ],
                    ),
                    const SizedBox(height: 4),
                    if (comment.text != null)
                      _ownText(context, comment.text!, Style.preview.copyWith(color: colors.ink), maxLines: 2),
                    const SizedBox(height: 4),
                    Row(
                      children: [
                        if (post?.isAd ?? false) ...[const _AdBadge(), const SizedBox(width: 6)],
                        // The caption alone, in its own direction: set inside an
                        // "on: …" sentence, an Arabic caption cut short left
                        // its Latin fragments stranded at the wrong end.
                        Expanded(
                          child: _ownText(
                            context,
                            postTitle.replaceAll('\n', ' '),
                            Style.meta.copyWith(color: colors.muted),
                            maxLines: 1,
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// One post and its comments
// ---------------------------------------------------------------------------

/// Who the composer is answering, and how.
typedef _Target = ({Comment comment, bool private});

class _PostThread extends StatefulWidget {
  const _PostThread({
    super.key,
    required this.inbox,
    required this.post,
    required this.focus,
    required this.revision,
    required this.onChanged,
  });

  final Inbox inbox;
  final Post post;
  final String? focus;
  final int revision;
  final VoidCallback onChanged;

  @override
  State<_PostThread> createState() => _PostThreadState();
}

class _PostThreadState extends State<_PostThread> {
  List<Comment>? _comments;
  _Target? _target;
  String? _busy;
  final _focusKey = GlobalKey();

  @override
  void initState() {
    super.initState();
    _read();
  }

  @override
  void didUpdateWidget(_PostThread old) {
    super.didUpdateWidget(old);
    if (old.revision != widget.revision) _read();
    if (old.focus != widget.focus && widget.focus != null) _scrollToFocus();
  }

  Future<void> _read() async {
    try {
      final comments = await widget.inbox.comments(widget.post.id);
      if (!mounted) return;
      final first = _comments == null;
      setState(() => _comments = comments);
      if (first) _scrollToFocus();
    } catch (_) {
      if (mounted && _comments == null) setState(() => _comments = const []);
    }
  }

  void _scrollToFocus() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final target = _focusKey.currentContext;
      if (target != null) Scrollable.ensureVisible(target, alignment: 0.3, duration: const Duration(milliseconds: 250));
    });
  }

  void _say(String text) {
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(text)));
  }

  /// Every action but writing. Done on Meta first; the list is read again after.
  Future<void> _act(Comment c, String action) async {
    if (action == 'delete' && !await _confirmDelete()) return;
    setState(() => _busy = c.id);
    try {
      await widget.inbox.commentAction(c.id, action);
      widget.onChanged();
      await _read();
    } on CommentRefused catch (e) {
      if (mounted) _say(commentRefusal(context.l, e.reason));
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  Future<bool> _confirmDelete() async {
    final l = context.l;
    final yes = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(l.commentDeleteTitle),
        content: Text(l.commentDeleteBody),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: Text(l.commentCancel)),
          TextButton(
            onPressed: () => Navigator.pop(context, true),
            style: TextButton.styleFrom(foregroundColor: context.rabta.urgent),
            child: Text(l.commentDelete),
          ),
        ],
      ),
    );
    return yes ?? false;
  }

  /// Raises a refusal for the composer to show; returns normally once sent.
  Future<void> _write(_Target target, String text) async {
    await widget.inbox.commentAction(
      target.comment.id,
      target.private ? 'private_reply' : 'reply',
      text: text,
    );
    if (!mounted) return;
    setState(() => _target = null);
    widget.onChanged();
    await _read();
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.rabta;
    final post = widget.post;
    final comments = _comments;
    final title = post.title;

    return Container(
      color: colors.ground,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            color: colors.surface,
            // No back control of its own: on a phone the page's back arrow
            // closes the post first (the PopScope above), and two arrows
            // stacked one under the other read as two different ways out.
            padding: const EdgeInsetsDirectional.fromSTEB(24, 16, 20, 16),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                _Thumb(post: post, size: 72),
                const SizedBox(width: 16),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      // What it is and where, in words: "Facebook ad", "Instagram post".
                      Row(
                        children: [
                          PlatformIcon(platform: _mark(post), size: 14),
                          const SizedBox(width: 6),
                          Text(
                            postKind(context.l, post),
                            style: Style.meta.copyWith(color: colors.ink, fontWeight: FontWeight.w700),
                          ),
                          if (post.isAd && post.adTitle != null && post.adTitle != title) ...[
                            Text(' · ', style: Style.meta.copyWith(color: colors.muted)),
                            Flexible(
                              child: _ownText(context, post.adTitle!, Style.meta.copyWith(color: colors.muted), maxLines: 1),
                            ),
                          ],
                        ],
                      ),
                      const SizedBox(height: 6),
                      title == null
                          ? Text(context.l.commentPostUntitled, style: Style.preview.copyWith(color: colors.muted))
                          : _ownText(context, title, Style.message.copyWith(color: colors.ink), maxLines: 4),
                      const SizedBox(height: 6),
                      Text(
                        context.l.commentsCount(post.commentCount),
                        style: Style.meta.copyWith(color: colors.muted),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
          Divider(height: 1, color: colors.edge),
          Expanded(
            child: comments == null
                ? Center(
                    child: SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 1.6, color: colors.muted),
                    ),
                  )
                : SingleChildScrollView(
                    padding: const EdgeInsets.fromLTRB(16, 16, 16, 24),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        for (final item in threadComments(comments))
                          _CommentTile(
                            key: item.comment.id == widget.focus ? _focusKey : null,
                            comment: item.comment,
                            platform: post.platform,
                            isReply: item.isReply,
                            focused: item.comment.id == widget.focus,
                            busy: _busy == item.comment.id,
                            target: _target?.comment.id == item.comment.id ? _target : null,
                            onReply: () => setState(() => _target = (comment: item.comment, private: false)),
                            onPrivate: () => setState(() => _target = (comment: item.comment, private: true)),
                            onAction: (a) => _act(item.comment, a),
                            onConversation: (id) => Navigator.of(context).pop(id),
                          ),
                      ],
                    ),
                  ),
          ),
          if (_target != null)
            _CommentComposer(
              key: ValueKey('${_target!.comment.id}-${_target!.private}'),
              target: _target!,
              onCancel: () => setState(() => _target = null),
              onSend: (text) => _write(_target!, text),
            ),
        ],
      ),
    );
  }
}

/// One comment, drawn the way Facebook and Instagram draw it, so a seller
/// knows it on sight: a round picture, the name and words in a bubble, and
/// the actions as small words underneath. The ones used on every comment stay
/// in view; Hide and Delete wait behind ⋯, a tap further from a mistake.
class _CommentTile extends StatelessWidget {
  const _CommentTile({
    super.key,
    required this.comment,
    required this.platform,
    required this.isReply,
    required this.focused,
    required this.busy,
    required this.target,
    required this.onReply,
    required this.onPrivate,
    required this.onAction,
    required this.onConversation,
  });

  final Comment comment;
  final String platform;
  final bool isReply;
  final bool focused;
  final bool busy;
  final _Target? target;
  final VoidCallback onReply;
  final VoidCallback onPrivate;
  final ValueChanged<String> onAction;
  final ValueChanged<String> onConversation;

  @override
  Widget build(BuildContext context) {
    final colors = context.rabta;
    final l = context.l;
    final c = comment;
    final name = c.fromShop ? l.commentShop : (c.authorName ?? l.commentSomeone);
    final facebook = platform == 'messenger';
    final quiet = Style.meta.copyWith(color: colors.muted);

    final bubble = Container(
      padding: const EdgeInsets.fromLTRB(14, 9, 14, 10),
      decoration: BoxDecoration(
        color: c.fromShop ? colors.accentSoft : colors.surface,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: focused ? colors.accent : colors.line, width: focused ? 1.5 : 1),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            name,
            textDirection: nameLayout(context, name).direction,
            style: Style.meta.copyWith(color: colors.ink, fontWeight: FontWeight.w700),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
          if (c.text != null) ...[
            const SizedBox(height: 2),
            _ownText(context, c.text!, Style.message.copyWith(color: colors.ink)),
          ],
        ],
      ),
    );

    final links = <Widget>[
      Text(waitedFor(context, c.sentAt), style: quiet),
      if (facebook && !c.fromShop)
        _Link(
          label: c.liked ? l.commentLiked : l.commentLike,
          active: c.liked,
          onTap: () => onAction(c.liked ? 'unlike' : 'like'),
        ),
      if (!c.fromShop) _Link(label: l.commentReply, active: target?.private == false, onTap: onReply),
      if (c.canReplyPrivately())
        _Link(label: l.commentReplyPrivately, active: target?.private == true, onTap: onPrivate),
      _MoreMenu(comment: c, onAction: onAction),
    ];

    return Padding(
      // Under the comment it answers, past that comment's picture.
      padding: EdgeInsetsDirectional.only(start: isReply ? 46 : 0, bottom: isReply ? 10 : 16),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _Face(name: name, shop: c.fromShop, size: isReply ? 28 : 36),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Opacity(opacity: c.hidden ? 0.5 : 1, child: bubble),
                if (c.attachmentUrl != null) ...[
                  const SizedBox(height: 6),
                  ClipRRect(
                    borderRadius: BorderRadius.circular(12),
                    child: Image.network(
                      c.attachmentUrl!,
                      height: 140,
                      fit: BoxFit.cover,
                      errorBuilder: (_, _, _) => const SizedBox.shrink(),
                    ),
                  ),
                ],
                // Said in full, because Meta's own rule surprises: the person
                // who wrote it still sees it, so to them nothing has changed.
                if (c.hidden)
                  _Note(
                    icon: Icons.visibility_off_outlined,
                    text: facebook ? l.commentHiddenFacebook(ownDirection(name)) : l.commentHiddenInstagram(ownDirection(name)),
                    color: colors.muted,
                  ),
                if (c.privateReplyAt != null)
                  Padding(
                    padding: const EdgeInsetsDirectional.only(start: 6, top: 4),
                    child: Wrap(
                      crossAxisAlignment: WrapCrossAlignment.center,
                      spacing: 4,
                      children: [
                        Icon(Icons.mark_email_read_outlined, size: 14, color: colors.accent),
                        Text(l.commentPrivateSent, style: Style.meta.copyWith(color: colors.accent)),
                        if (c.privateReplyConversationId != null)
                          _Link(
                            label: l.commentOpenConversation,
                            active: true,
                            onTap: () => onConversation(c.privateReplyConversationId!),
                          ),
                      ],
                    ),
                  ),
                Padding(
                  padding: const EdgeInsetsDirectional.only(start: 6, top: 2),
                  child: busy
                      ? Padding(
                          padding: const EdgeInsets.symmetric(vertical: 8),
                          child: SizedBox(
                            width: 14,
                            height: 14,
                            child: CircularProgressIndicator(strokeWidth: 1.6, color: colors.muted),
                          ),
                        )
                      : Wrap(
                          crossAxisAlignment: WrapCrossAlignment.center,
                          spacing: 14,
                          children: links,
                        ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// A round picture: the first letter of a customer's name, or the shop's own
/// mark on its replies. Meta sends no picture with a comment.
class _Face extends StatelessWidget {
  const _Face({required this.name, required this.shop, required this.size});

  final String name;
  final bool shop;
  final double size;

  @override
  Widget build(BuildContext context) {
    final colors = context.rabta;
    final letter = name.trim().isEmpty ? '?' : name.trim().characters.first.toUpperCase();
    return Container(
      width: size,
      height: size,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: shop ? colors.accent : colors.accentSoft,
        shape: BoxShape.circle,
      ),
      child: shop
          ? Icon(Icons.storefront_outlined, size: size * 0.5, color: colors.onAccent)
          : Text(letter, style: Style.name.copyWith(color: colors.ink, fontSize: size * 0.42, fontWeight: FontWeight.w700)),
    );
  }
}

/// An action as a word under the bubble, as Meta's apps draw them.
class _Link extends StatelessWidget {
  const _Link({required this.label, required this.onTap, this.active = false});

  final String label;
  final VoidCallback onTap;
  final bool active;

  @override
  Widget build(BuildContext context) {
    final colors = context.rabta;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(6),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 2),
        child: Text(
          label,
          style: Style.meta.copyWith(color: active ? colors.accent : colors.ink, fontWeight: FontWeight.w700),
        ),
      ),
    );
  }
}

/// Hide and Delete: the actions that change what customers see, kept one tap
/// further away than answering.
class _MoreMenu extends StatelessWidget {
  const _MoreMenu({required this.comment, required this.onAction});

  final Comment comment;
  final ValueChanged<String> onAction;

  @override
  Widget build(BuildContext context) {
    final colors = context.rabta;
    final l = context.l;
    final c = comment;

    PopupMenuItem<String> item(String value, IconData icon, String label, Color color) => PopupMenuItem(
          value: value,
          child: Row(
            children: [
              Icon(icon, size: 18, color: color),
              const SizedBox(width: 10),
              Text(label, style: Style.preview.copyWith(color: color)),
            ],
          ),
        );

    return PopupMenuButton<String>(
      tooltip: l.commentMore,
      onSelected: onAction,
      padding: EdgeInsets.zero,
      icon: Icon(Icons.more_horiz, size: 20, color: colors.muted),
      style: IconButton.styleFrom(visualDensity: VisualDensity.compact),
      itemBuilder: (context) => [
        if (!c.fromShop)
          c.hidden
              ? item('unhide', Icons.visibility_outlined, l.commentUnhide, colors.ink)
              : item('hide', Icons.visibility_off_outlined, l.commentHide, colors.ink),
        item('delete', Icons.delete_outline, l.commentDelete, colors.urgent),
      ],
    );
  }
}

class _Note extends StatelessWidget {
  const _Note({required this.icon, required this.text, required this.color});

  final IconData icon;
  final String text;
  final Color color;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsetsDirectional.only(start: 6, top: 4),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(padding: const EdgeInsets.only(top: 1), child: Icon(icon, size: 14, color: color)),
            const SizedBox(width: 5),
            Flexible(child: Text(text, style: Style.meta.copyWith(color: color))),
          ],
        ),
      );
}

class _CommentComposer extends StatefulWidget {
  const _CommentComposer({super.key, required this.target, required this.onCancel, required this.onSend});

  final _Target target;
  final VoidCallback onCancel;
  final Future<void> Function(String text) onSend;

  @override
  State<_CommentComposer> createState() => _CommentComposerState();
}

class _CommentComposerState extends State<_CommentComposer> {
  final _text = TextEditingController();
  final _focus = FocusNode();
  bool _sending = false;
  String? _refusal;

  @override
  void initState() {
    super.initState();
    _focus.requestFocus();
  }

  @override
  void dispose() {
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final text = _text.text.trim();
    if (text.isEmpty || _sending) return;
    setState(() {
      _sending = true;
      _refusal = null;
    });
    try {
      await widget.onSend(text);
    } on CommentRefused catch (e) {
      if (mounted) setState(() => _refusal = e.reason);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.rabta;
    final l = context.l;
    final target = widget.target;
    final name = target.comment.authorName ?? l.commentSomeone;

    return Container(
      decoration: BoxDecoration(
        color: colors.surface,
        border: Border(top: BorderSide(color: colors.edge)),
      ),
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Icon(target.private ? Icons.mail_outline : Icons.public, size: 15, color: colors.accent),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  target.private ? l.commentPrivateTo(ownDirection(name)) : l.commentReplyingTo(ownDirection(name)),
                  style: Style.name.copyWith(color: colors.ink, fontWeight: FontWeight.w700),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              IconButton(
                onPressed: widget.onCancel,
                icon: const Icon(Icons.close, size: 18),
                tooltip: l.commentCancel,
                color: colors.muted,
                visualDensity: VisualDensity.compact,
              ),
            ],
          ),
          Text(
            target.private ? l.commentPrivateNote : l.commentPublicNote,
            style: Style.meta.copyWith(color: colors.muted),
          ),
          if (_refusal != null) ...[
            const SizedBox(height: 8),
            Row(
              children: [
                Icon(Icons.error_outline, size: 15, color: colors.urgent),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(commentRefusal(l, _refusal!), style: Style.preview.copyWith(color: colors.urgent)),
                ),
              ],
            ),
          ],
          const SizedBox(height: 10),
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Expanded(
                child: CallbackShortcuts(
                  bindings: {const SingleActivator(LogicalKeyboardKey.enter): _send},
                  child: ValueListenableBuilder<TextEditingValue>(
                    valueListenable: _text,
                    builder: (context, value, _) => TextField(
                      controller: _text,
                      focusNode: _focus,
                      enabled: !_sending,
                      minLines: 1,
                      maxLines: 4,
                      textDirection: directionOf(value.text),
                      style: Style.message.copyWith(color: colors.ink),
                      cursorColor: colors.accent,
                      decoration: InputDecoration(
                        hintText: l.commentReplyHint,
                        hintStyle: Style.preview.copyWith(color: colors.muted),
                        filled: true,
                        fillColor: colors.ground,
                        contentPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 13),
                        border: _border(colors.line),
                        enabledBorder: _border(colors.line),
                        focusedBorder: _border(colors.accent, 1.5),
                        disabledBorder: _border(colors.line),
                      ),
                    ),
                  ),
                ),
              ),
              const SizedBox(width: 10),
              ValueListenableBuilder<TextEditingValue>(
                valueListenable: _text,
                builder: (context, value, _) {
                  final ready = !_sending && value.text.trim().isNotEmpty;
                  return Stamp(
                    radius: 999,
                    enabled: ready,
                    child: IconButton.filled(
                      onPressed: ready ? _send : null,
                      tooltip: _sending ? l.sending : l.sendReply,
                      icon: Icon(
                        _sending ? Icons.more_horiz : Icons.send,
                        size: 18,
                        textDirection: Directionality.of(context),
                      ),
                      style: IconButton.styleFrom(
                        backgroundColor: colors.accent,
                        foregroundColor: colors.onAccent,
                        disabledBackgroundColor: colors.accentSoft,
                        disabledForegroundColor: colors.muted,
                        padding: const EdgeInsets.all(13),
                        shape: const CircleBorder(),
                      ),
                    ),
                  );
                },
              ),
            ],
          ),
        ],
      ),
    );
  }
}

OutlineInputBorder _border(Color color, [double width = 1]) => OutlineInputBorder(
      borderRadius: BorderRadius.circular(22),
      borderSide: BorderSide(color: color, width: width),
    );

/// The brand a post wears. A Page's account is stored as `messenger`, for its
/// messages, but its posts are Facebook's, and the Messenger mark on a post
/// read as a message.
String _mark(Post post) => post.platform == 'messenger' ? 'facebook' : post.platform;
