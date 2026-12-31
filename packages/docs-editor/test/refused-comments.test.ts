import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { ArtifactError } from '@openartifactsai/runtime';
import { copyRefused, dismissRefused, refusalAdvice, refusalReason, showRefused, suggestionReplyAdvice, useRefused } from '../src/comments/refused.ts';
import { TEXT_GONE, TargetGone } from '../src/comments/target.ts';
import { keepReplyDraft, noteOutcome, outcomeOf, replyTooLate, replyTooLateSaid, takeReplyDraft } from '../src/suggest/reply.ts';

const draftOf = (id: number) => useRefused.getState().drafts.find(draft => draft.id === id);

describe('a comment the server refused', () => {
  beforeEach(() => useRefused.setState({ drafts: [] }));

  it('reads why from the code the server answered with', () => {
    assert.equal(refusalReason(new ArtifactError('not_found', 'No comment thread t9.')), 'thread_gone');
    assert.equal(refusalReason(new ArtifactError('not_writer', 'Only editors and commenters can do that.')), 'no_access');
    assert.equal(refusalReason({ name: 'ArtifactError', code: 'not_writer', message: 'Viewers cannot comment.' }), 'no_access');
    assert.equal(refusalReason(new ArtifactError('not_granted', 'This doc is no longer shared with you.')), 'no_access');
    assert.equal(refusalReason(new ArtifactError('invalid', 'to is a list of at most 20 names.')), 'invalid');
    assert.equal(refusalReason(new ArtifactError('conflict', 'Busy.')), 'other');
    assert.equal(refusalReason(new Error('odd')), 'other');
    assert.equal(refusalReason(null), 'other');
    assert.equal(refusalReason(new TargetGone(TEXT_GONE)), 'target_gone');
  });

  it('says what to do for each reason', () => {
    assert.match(refusalAdvice('thread_gone', 'reply'), /deleted.*post it as a new comment/);
    assert.match(refusalAdvice('no_access', 'comment'), /no longer comment.*Copy your comment.*ask the owner/);
    assert.match(refusalAdvice('invalid', 'reply'), /Copy your reply.*naming fewer people/);
    assert.match(refusalAdvice('other', 'reply'), /Copy your reply/);
    assert.equal(refusalAdvice('target_gone', 'comment'), 'To keep your comment, copy it and post it on other text.');
  });

  it('says a waiting comment whose words were deleted was not posted, and keeps its words', () => {
    const shown = showRefused('A comment that waited to be sent could not be saved', 'Is nine right?', 'comment', new TargetGone(TEXT_GONE));
    assert.equal(draftOf(shown.id)?.detail, 'The text you were commenting on was deleted.');
    assert.equal(draftOf(shown.id)?.advice, refusalAdvice('target_gone', 'comment'));
    assert.equal(draftOf(shown.id)?.text, 'Is nine right?');
  });

  it('keeps the whole draft, the server’s words and the advice until it is closed', () => {
    const text = `Check the totals in the second table.\n${'More detail. '.repeat(40)}`;
    const shown = showRefused('The reply could not be saved', text, 'reply', new ArtifactError('not_found', 'No comment thread t9.'));
    assert.deepEqual(draftOf(shown.id), { id: shown.id, title: 'The reply could not be saved', detail: 'No comment thread t9.', advice: refusalAdvice('thread_gone', 'reply'), text, copy: 'idle' });
    dismissRefused(shown.id);
    assert.equal(draftOf(shown.id), undefined);
  });

  it('shows at most three at once, the newest last', () => {
    const ids = ['one', 'two', 'three', 'four'].map(word => showRefused('Not saved', word, 'comment', new ArtifactError('invalid', 'no')).id);
    assert.deepEqual(
      useRefused.getState().drafts.map(draft => draft.text),
      ['two', 'three', 'four'],
    );
    assert.equal(draftOf(ids[0]!), undefined);
  });

  it('copies the whole draft and says so', async () => {
    const text = 'Line one\nLine two with “quotes” and émojis 🎯';
    const { id } = showRefused('Not saved', text, 'comment', new ArtifactError('not_writer', 'no'));
    const written: string[] = [];
    await copyRefused(id, { writeText: async value => void written.push(value) });
    assert.deepEqual(written, [text]);
    assert.equal(draftOf(id)?.copy, 'copied');
  });

  it('shows the text to copy by hand when the clipboard says no, or there is none', async () => {
    const first = showRefused('Not saved', 'first draft', 'comment', new ArtifactError('invalid', 'no'));
    await copyRefused(first.id, {
      writeText: async () => {
        throw new DOMException('Document is not focused.', 'NotAllowedError');
      },
    });
    assert.equal(draftOf(first.id)?.copy, 'manual');
    const second = showRefused('Not saved', 'second draft', 'reply', new ArtifactError('invalid', 'no'));
    await copyRefused(second.id, null);
    assert.equal(draftOf(second.id)?.copy, 'manual');
    assert.equal(draftOf(second.id)?.text, 'second draft');
  });
});

describe('a reply on a suggestion the server refused', () => {
  beforeEach(() => useRefused.setState({ drafts: [] }));

  it('says where the words are: back in the box, or kept for the suggestion', () => {
    assert.match(suggestionReplyAdvice('box'), /^Your words are back in the reply box\. You can try again, or copy them and reload the page\.$/);
    assert.match(suggestionReplyAdvice('card'), /kept until you reload or leave this page\. To find them, open the suggestion again\.$/);
  });

  it('says how the suggestion went once a reply can’t be sent from it, as far as the page knows', () => {
    assert.equal(replyTooLate('accepted'), 'This suggestion was accepted; a reply can no longer be sent from here.');
    assert.equal(replyTooLate('rejected'), 'This suggestion was rejected; a reply can no longer be sent from here.');
    assert.equal(replyTooLate('decided'), 'This suggestion was accepted or rejected; a reply can no longer be sent from here.');
    assert.equal(replyTooLate('other'), 'A reply can no longer be sent from here.');
    assert.equal(replyTooLateSaid('rejected'), 'This suggestion is no longer pending. This suggestion was rejected; a reply can no longer be sent from here.');
    assert.equal(replyTooLateSaid('other'), 'This suggestion is no longer pending. A reply can no longer be sent from here.');
  });

  it('keeps how a suggestion went until it is open again, and reads it from its other talks when the page wasn’t told', () => {
    noteOutcome(['sg_1', 'sg_2'], 'accepted');
    assert.equal(outcomeOf('sg_1'), 'accepted');
    noteOutcome(['sg_1'], 'decided');
    assert.equal(outcomeOf('sg_1'), 'decided');
    assert.equal(outcomeOf('sg_1', ['rejected']), 'rejected');
    noteOutcome(['sg_1', 'sg_2'], null);
    assert.equal(outcomeOf('sg_2'), 'other');
    assert.equal(outcomeOf('sg_2', ['closed', 'accepted']), 'accepted');
    assert.equal(outcomeOf('sg_2', ['withdrawn']), 'other');
  });

  it('shows that advice in place of the one for its reason', () => {
    const shown = showRefused('The reply could not be saved', 'Why ten?', 'reply', new ArtifactError('conflict', 'Busy.'), suggestionReplyAdvice('card'));
    assert.equal(draftOf(shown.id)?.advice, suggestionReplyAdvice('card'));
    assert.equal(draftOf(shown.id)?.detail, 'Busy.');
  });

  it('keeps the words for that suggestion of that tab, and hands them back once', () => {
    keepReplyDraft('t1', 'sg_1', 'Why ten?');
    keepReplyDraft('t1', 'sg_2', '   ');
    assert.equal(takeReplyDraft('t2', 'sg_1'), null);
    assert.equal(takeReplyDraft('t1', 'sg_2'), null);
    assert.equal(takeReplyDraft('t1', 'sg_1'), 'Why ten?');
    assert.equal(takeReplyDraft('t1', 'sg_1'), null);
  });
});
