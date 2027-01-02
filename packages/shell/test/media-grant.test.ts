/**
 * The Shell's side of a page's media: the consent dialog takes a media ask (`grant/ask` with `cap: 'media'`) and
 * answers it with the ask's own source for this artifact; a media answer covers only the asks of its kind; and the AI
 * models panel's media rows (a kind's source list with "Default (…)", sources that cannot answer greyed, the artifact's
 * permission, what it made) and the bodies of its changes (`media.artifact`).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GrantAskEvent, GrantsListResponse, MediaListResponse, MediaSourceView } from '@openartifactsai/protocol';
import { translate, type MessageKey } from '../src/lib/i18n.ts';
import { MEDIA_ASK_KEYS, coveredAsks, isMediaAsk, mediaAnswerOf, shownAsk, withAsk, withPending } from '../src/shell/grant.ts';
import { MEDIA_DEFAULT, mediaForgetOf, mediaRows, mediaSourceChangeOf, mediaSourceOptions, mediaUsageText } from '../src/shell/media-usage.ts';

const say = (key: MessageKey, vars?: Record<string, string | number>): string => translate('en', key, vars);
const ART = 'art_media_shell1';

const mediaAsk = (ask: string, kind: 'speech' | 'transcript' | 'image', source = 'fix', artifactId = ART): GrantAskEvent => ({
  type: 'grant/ask',
  ask,
  artifactId,
  cap: 'media',
  images: false,
  title: 'Pictures',
  choices: [],
  media: { kind, source, label: 'Fixture', remote: true },
});

const sampleAsk = (ask: string): GrantAskEvent => ({ type: 'grant/ask', ask, artifactId: ART, cap: 'sample', images: false, title: 'Pictures', choices: [] });

describe('the consent dialog and a media ask', () => {
  it('takes a media ask with its kind and source; leaves one without them, and caps it does not know', () => {
    const list = withAsk([], mediaAsk('media_1', 'image'), ART);
    assert.equal(list.length, 1);
    assert.ok(isMediaAsk(shownAsk(list)!));
    assert.equal(withAsk([], { ...mediaAsk('media_2', 'image'), media: undefined }, ART).length, 0);
    assert.equal(withAsk([], { ...mediaAsk('media_3', 'image'), cap: 'film' as never }, ART).length, 0);
    assert.equal(withAsk([], mediaAsk('media_4', 'image', 'fix', 'art_other'), ART).length, 0);
    // A Shell that loads while one waits finds it in grants.list's pending.
    assert.equal(withPending([], [mediaAsk('media_5', 'speech')], ART).length, 1);
  });

  it('has words for every kind, in every language', () => {
    for (const kind of ['speech', 'transcript', 'image'] as const) {
      const keys = MEDIA_ASK_KEYS[kind];
      for (const locale of ['en', 'zh-CN', 'pt-BR'] as const) {
        assert.ok(translate(locale, keys.title, { title: 'T' }).includes('T'), `${locale} ${kind}`);
        assert.ok(translate(locale, keys.body).length > 10);
      }
    }
  });

  it('answers with the ask’s own source for this artifact; "Don’t allow" and closing as for a model ask', () => {
    const ask = mediaAsk('media_1', 'image', 'alt');
    assert.deepEqual(mediaAnswerOf(ask, 'allow'), { ask: 'media_1', allow: true, provider: 'alt', scope: 'artifact' });
    assert.deepEqual(mediaAnswerOf(ask, 'deny'), { ask: 'media_1', allow: false });
    assert.deepEqual(mediaAnswerOf(ask, 'dismissed'), { ask: 'media_1', allow: false, dismissed: true });
  });

  it('a media answer covers the asks of its kind (with its source, when it allows), never a model ask', () => {
    const shown = mediaAsk('media_1', 'image');
    const asks = [shown, mediaAsk('media_2', 'image'), mediaAsk('media_3', 'image', 'alt'), mediaAsk('media_4', 'speech'), sampleAsk('smp_1')];
    assert.deepEqual(coveredAsks(asks, shown, mediaAnswerOf(shown, 'allow')).map((a) => a.ask), ['media_2']);
    assert.deepEqual(coveredAsks(asks, shown, mediaAnswerOf(shown, 'deny')).map((a) => a.ask), ['media_2', 'media_3']);
    // And a model answer covers no media ask.
    const model = sampleAsk('smp_0');
    assert.deepEqual(coveredAsks([model, ...asks], model, { ask: 'smp_0', allow: false }).map((a) => a.ask), ['smp_1']);
  });
});

const source = (name: string, kinds: MediaSourceView['kinds'], extra: Partial<MediaSourceView> = {}): MediaSourceView => ({ name, label: name.toUpperCase(), kinds, hasKey: false, remote: true, ...extra });
const MEDIA: MediaListResponse = {
  sources: [
    source('fix', ['speech', 'transcript', 'image']),
    source('alt', ['image'], { keyEnv: { name: 'ALT_KEY', set: false } }),
    source('harness:kit', ['speech'], { harness: 'kit', available: false }),
  ],
  default: { speech: 'fix', image: 'fix' },
  limits: { speech: 0, transcript: 0, image: 0, music: 0, sfx: 0, video: 0 },
  dailyLimits: { speech: 0, transcript: 0, image: 0, music: 0, sfx: 0, video: 0 },
  prefer: { speech: 'app', transcript: 'app', image: 'app', music: 'app', sfx: 'app', video: 'app' },
  kinds: [],
  providers: [],
  suggestions: [],
  package: {} as never,
};

describe('the AI models panel’s media rows', () => {
  it('a kind’s choices: the default by its label, the sources that make it, those that cannot answer greyed', () => {
    assert.deepEqual(mediaSourceOptions('image', MEDIA, undefined, say), [
      { value: MEDIA_DEFAULT, label: 'Default (FIX)' },
      { value: 'fix', label: 'FIX' },
      { value: 'alt', label: 'ALT', disabled: true },
    ]);
    assert.deepEqual(mediaSourceOptions('speech', MEDIA, undefined, say).map((o) => [o.value, !!o.disabled]), [
      [MEDIA_DEFAULT, false],
      ['fix', false],
      ['harness:kit', true],
    ]);
    assert.equal(mediaSourceOptions('transcript', MEDIA, undefined, say)[0]!.label, 'Default (none set up)');
    // The artifact's own source stays listed when it is gone.
    assert.deepEqual(mediaSourceOptions('image', MEDIA, 'removed', say).at(-1), { value: 'removed', label: 'removed', disabled: true });
  });

  it('rows: the artifact’s source, its permission, what it made', () => {
    const grants: GrantsListResponse = { grants: { artifacts: { [ART]: { media: { allow: { image: { source: 'alt', at: 'now' } }, sources: { image: 'alt' } } } } } };
    const summary = { media: { today: { image: { calls: 2, chars: 0, seconds: 0, images: 3 } }, month: {}, total: { image: { calls: 2, chars: 0, seconds: 0, images: 3 } } } };
    const rows = mediaRows(ART, MEDIA, grants, summary, say);
    assert.deepEqual(rows.map((r) => r.kind), ['speech', 'transcript', 'image']);
    const image = rows.find((r) => r.kind === 'image')!;
    assert.equal(image.value, 'alt');
    assert.equal(image.allowed, 'alt');
    assert.equal(image.denied, false);
    assert.equal(mediaUsageText('image', image.usage?.today, say, 'en'), '2 calls · 3 pictures');
    assert.equal(mediaUsageText('image', image.usage?.month, say, 'en'), '—');
    assert.equal(mediaUsageText('sfx', { calls: 2, chars: 0, images: 0, seconds: 1.48 }, say, 'en'), '2 calls · 1.48 s of audio');
    assert.equal(mediaUsageText('transcript', { calls: 2, chars: 0, images: 0, seconds: 8.1 }, say, 'en'), '2 calls · 8.1 s of audio');
    const history = mediaRows(ART, null, null, summary, say);
    assert.deepEqual(history.map((r) => r.kind), ['image'], 'usage remains visible without a list of sources');
    assert.deepEqual(history[0]?.usage, image.usage);
    const speech = rows.find((r) => r.kind === 'speech')!;
    assert.equal(speech.value, MEDIA_DEFAULT);
    assert.equal(speech.allowed, null);
    // Refused: no kind is allowed.
    const refused = mediaRows(ART, MEDIA, { grants: { artifacts: { [ART]: { media: { allow: { image: { source: 'fix', at: 'now' } }, denied: { at: 'now' } } } } } }, null, say);
    assert.ok(refused.every((r) => r.allowed === null && r.denied));
    // No source and nothing made or chosen: no rows.
    assert.deepEqual(mediaRows(ART, { ...MEDIA, sources: [] }, { grants: {} }, null, say), []);
  });

  it('the bodies of the panel’s changes', () => {
    assert.deepEqual(mediaSourceChangeOf(ART, 'image', 'alt'), { artifactId: ART, kind: 'image', source: 'alt' });
    assert.deepEqual(mediaSourceChangeOf(ART, 'image', MEDIA_DEFAULT), { artifactId: ART, kind: 'image', source: null });
    assert.deepEqual(mediaForgetOf(ART, 'speech'), { artifactId: ART, forget: true, kind: 'speech' });
    assert.deepEqual(mediaForgetOf(ART), { artifactId: ART, forget: true });
  });
});
