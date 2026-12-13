// Comments: the rules on the screen that a screenshot would not catch.

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:rabta/data.dart';
import 'package:rabta/l10n/app_localizations.dart';
import 'package:rabta/strings.dart';

final _now = DateTime.utc(2026, 12, 6, 12);

Comment _comment(
  String id, {
  String? parent,
  DateTime? at,
  bool fromShop = false,
  DateTime? privateReplyAt,
}) =>
    Comment(
      id: id,
      postId: 'p1',
      externalId: id,
      parentExternalId: parent,
      authorName: 'Sara',
      fromShop: fromShop,
      text: 'price?',
      attachmentUrl: null,
      sentAt: at ?? _now,
      hidden: false,
      liked: false,
      privateReplyConversationId: null,
      privateReplyAt: privateReplyAt,
    );

void main() {
  group('a post\'s comments as a thread', () {
    test('replies sit under their comment, oldest first, as Meta shows them', () {
      final thread = threadComments([
        _comment('b', at: _now.add(const Duration(minutes: 2))),
        _comment('a-reply', parent: 'a', at: _now.add(const Duration(minutes: 3))),
        _comment('a', at: _now),
        _comment('a-reply-earlier', parent: 'a', at: _now.add(const Duration(minutes: 1))),
      ]);
      expect(
        [for (final t in thread) '${t.comment.id}${t.isReply ? '↳' : ''}'],
        ['a', 'a-reply-earlier↳', 'a-reply↳', 'b'],
      );
    });

    test('a reply to a comment we never received is shown, not lost', () {
      final thread = threadComments([_comment('orphan', parent: 'before-connecting')]);
      expect(thread.single.comment.id, 'orphan');
      expect(thread.single.isReply, isFalse);
    });
  });

  group('the open post after a reload', () {
    Post post(String id, int count) => Post(
          id: id,
          platform: 'messenger',
          isAd: false,
          adTitle: null,
          caption: 'Test Post',
          thumbnailUrl: null,
          permalink: null,
          lastCommentAt: _now,
          commentCount: count,
        );

    test('takes the fresh copy when the post is still listed', () {
      expect(reopened(post('p1', 1), [post('p2', 3), post('p1', 2)]).commentCount, 2);
    });

    test('says nothing is left once its last comment is deleted', () {
      // The list holds only posts with comments, so the post leaves it; the
      // header said "1 comment" until a page refresh (owner, 13 December).
      final open = reopened(post('p1', 1), [post('p2', 3)]);
      expect(open.id, 'p1');
      expect(open.caption, 'Test Post');
      expect(open.commentCount, 0);
    });
  });

  group('a private reply', () {
    test('is offered once per comment, within 7 days, and never on the shop\'s own', () {
      expect(_comment('a', at: _now).canReplyPrivately(now: _now), isTrue);
      expect(
        _comment('a', at: _now.subtract(const Duration(days: 7, minutes: 1))).canReplyPrivately(now: _now),
        isFalse,
      );
      expect(_comment('a', privateReplyAt: _now).canReplyPrivately(now: _now), isFalse);
      expect(_comment('a', fromShop: true).canReplyPrivately(now: _now), isFalse);
    });
  });

  group('an account connected before comments existed', () {
    Account account(String platform, List<String>? scopes) =>
        Account(id: 'x', platform: platform, name: 'Shop', status: 'active', grantedScopes: scopes);

    test('is told to connect again; one that granted them is not', () {
      expect(account('messenger', null).commentsAllowed, isFalse);
      expect(account('messenger', ['pages_messaging']).commentsAllowed, isFalse);
      expect(account('messenger', ['pages_read_user_content']).commentsAllowed, isFalse,
          reason: 'reading without engagement could not reply or hide');
      expect(account('messenger', ['pages_read_user_content', 'pages_manage_engagement']).commentsAllowed, isTrue);
      expect(account('instagram', ['instagram_manage_messages']).commentsAllowed, isFalse);
      expect(account('instagram', ['instagram_manage_comments']).commentsAllowed, isTrue);
      expect(account('whatsapp', ['instagram_manage_comments']).commentsAllowed, isFalse);
    });
  });

  group('what the seller reads when an action fails', () {
    late L ar;
    late L en;

    setUpAll(() async {
      ar = await L.delegate.load(const Locale('ar'));
      en = await L.delegate.load(const Locale('en'));
    });

    test('each refusal has its own sentence, in both languages', () {
      const reasons = [
        'too_long',
        'disconnected',
        'unreachable',
        'not_found',
        'private_reply_used',
        'private_reply_expired',
        'not_supported',
        'rejected',
      ];
      for (final language in [ar, en]) {
        final said = <String, String>{};
        for (final reason in reasons) {
          final sentence = commentRefusal(language, reason);
          expect(said.containsKey(sentence), isFalse, reason: '$reason says the same as ${said[sentence]}');
          said[sentence] = reason;
        }
      }
      for (final reason in reasons) {
        expect(commentRefusal(ar, reason), matches(RegExp(r'[؀-ۿ]')));
      }
    });

    test('a lost connection is not described as a failed reply', () {
      // The reply's sentence ends "to reply"; seen on a Hide, 6 December.
      expect(commentRefusal(en, 'disconnected'), isNot(contains('reply')));
      expect(commentRefusal(en, 'disconnected'), en.commentFailedDisconnected);
    });

    test('an unfamiliar code is stated plainly', () {
      expect(commentRefusal(en, 'new_from_meta'), en.commentFailedRejected);
    });

    test('a post says what it is and where, four ways, in both languages', () {
      Post post(String platform, bool ad) => Post(
            id: 'p',
            platform: platform,
            isAd: ad,
            adTitle: null,
            caption: null,
            thumbnailUrl: null,
            permalink: null,
            lastCommentAt: null,
            commentCount: 0,
          );
      for (final l in [ar, en]) {
        final said = {
          postKind(l, post('messenger', false)),
          postKind(l, post('messenger', true)),
          postKind(l, post('instagram', false)),
          postKind(l, post('instagram', true)),
        };
        expect(said.length, 4);
      }
      expect(postKind(en, post('messenger', true)), 'Facebook ad');
      expect(postKind(ar, post('instagram', false)), contains('إنستغرام'));
    });

    test('a hidden comment says who can still see it, as each platform rules', () {
      // Facebook shows a hidden comment to its author and their friends, so a
      // seller testing with their own account saw "nothing happen" (13 Dec).
      for (final l in [ar, en]) {
        final facebook = l.commentHiddenFacebook('Sara');
        final instagram = l.commentHiddenInstagram('Sara');
        expect(facebook, contains('Sara'));
        expect(instagram, contains('Sara'));
        expect(facebook, isNot(instagram));
      }
      expect(ar.commentHiddenFacebook('Sara'), matches(RegExp(r'[؀-ۿ]')));
    });

    test('comment counts use Arabic\'s plural forms', () {
      expect(ar.commentsCount(1), 'تعليق واحد');
      expect(ar.commentsCount(2), 'تعليقان');
      expect(ar.commentsCount(5), '5 تعليقات');
      expect(en.commentsCount(5), '5 comments');
    });
  });
}
