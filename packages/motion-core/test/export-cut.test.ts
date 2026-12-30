import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recordingSceneModule, readRecordingModule, setRecordingFaceShape, withTakeSaid, type RecordingTake } from '../src/video-clips/recording.ts';
import {
  HAND_TITLES_MODULE,
  LAID_MODULE,
  RECUT_MODULE,
  SCENES_MODULE,
  blankSceneModule,
  cutForExport,
  filmSeconds,
  filmForExport,
  parseHandTitles,
  parseLaidRecord,
  parseRecutRecord,
  readSaidLine,
  sceneModuleName,
  serializeHandTitles,
  serializeLaidRecord,
  serializeRecutRecord,
  videoSceneModule,
  withClipFrom,
  withSceneId,
  type FilmAsset,
  type FilmModule,
  type HandTitle,
  type LaidItem,
  type RecutEntry,
  type SaidLine,
} from '../src/index.ts';

const written = (text: string | null): string => {
  assert.ok(text !== null);
  return text;
};
const json = (name: string, text: string | null): FilmModule => ({ name, kind: 'json', text: written(text) });
const scenes = (list: Array<{ id: string; dur: number; name?: string; desc?: string }>): FilmModule => json(SCENES_MODULE, JSON.stringify({ scenes: list }));
const recut = (entries: RecutEntry[]): FilmModule => json(RECUT_MODULE, serializeRecutRecord({ scenes: entries }));
const sceneCode = (id: string, text: string): FilmModule => ({ name: sceneModuleName(id), kind: 'js', text });
const title = (id: string, scene: string): HandTitle => ({ id, scene, text: 'Hi', x: 0.5, y: 0.5, size: 0.07, ink: 'main' });
const laid = (id: string, scene: string, extra: Partial<LaidItem> = {}): LaidItem => ({ id, kind: 'photo', asset: 'logo.png', scene, at: 0.5, dur: 1, box: { x: 0.1, y: 0.1, w: 0.3, h: 0.3 }, ...extra });
const mp4 = (name: string): FilmAsset => ({ name, ref: `_blob/${name}`, mime: 'video/mp4' });
const module = (modules: readonly FilmModule[], name: string): FilmModule => {
  const found = modules.find((each) => each.name === name);
  assert.ok(found !== undefined, name);
  return found;
};

const take: RecordingTake = {
  id: 'rec-cam123', shows: 'screen', from: 0, voice: 'rec-cam123-1.mp4', face: null,
  parts: [['rec-cam123-1.mp4', 0, 3]],
};
const speech = [
  { at: 0, dur: 0.35, text: 'Early' },
  { at: 0.8, dur: 0.35, text: 'Boundary' },
  { at: 1.3, dur: 0.3, text: 'Middle' },
  { at: 2, dur: 0.4, text: 'Late' },
  { at: 2.7, dur: 0.3, text: 'End' },
];
const middle = { key: 'cut', piece: { of: 'desk', from: 0.75, was: 3 }, trimFrom: 0.25, filmDur: 1, playDur: 0.5 };

test('copied and retimed recordings keep the scene prefix and the words and titles that overlap the original time', () => {
  const prefix = 'kit.from("", "rec-cam123");\n';
  const scene = sceneCode('desk', prefix + recordingSceneModule({ ...take, said: speech }));
  const labels = [
    { ...title('before', 'desk'), from: 0, to: 0.6 },
    { ...title('crossing', 'desk'), from: 0.8, to: 1.2 },
    { ...title('after', 'desk'), from: 2, to: 2.8 },
    { ...title('off', 'desk'), from: 1, to: 2, hidden: true as const },
  ];
  const film = { script: '', assets: [], modules: [scenes([{ id: 'desk', dur: 3 }]), scene, json(HAND_TITLES_MODULE, serializeHandTitles(labels))] };
  const output = filmForExport(film, [], [middle]);
  const copied = module(output.modules, scene.name).text;
  assert.ok(copied.startsWith(prefix));
  assert.deepEqual(readRecordingModule(copied.slice(prefix.length))?.said, speech.slice(1, 3));
  assert.deepEqual(parseHandTitles(module(output.modules, HAND_TITLES_MODULE).text).map((label) => label.id), ['crossing']);
  assert.equal(scene.text, prefix + recordingSceneModule({ ...take, said: speech }));
});

test('a mirrored camera stays mirrored through a caption edit and a shape change', () => {
  const face = { src: 'rec-cam123-face.mp4', x: 0.7, y: 0.2, w: 0.25 };
  const mirrored = recordingSceneModule({ ...take, face }).replace('a circle', 'a mirrored circle').replace('object-fit:cover;', 'object-fit:cover;transform:scaleX(-1);');
  const name = sceneModuleName(take.id);
  const changed = withTakeSaid(new Map([[name, mirrored]]), take.id, speech, sceneModuleName)?.get(name);
  assert.ok(changed);
  const square = setRecordingFaceShape(changed, 'square');
  assert.ok(square);
  const read = readRecordingModule(square);
  assert.deepEqual(read?.said, speech);
  assert.equal(read?.faceShape, 'square');
  assert.match(square, /scaleX\(-1\)/);
  assert.equal(setRecordingFaceShape(square, 'circle'), changed);
});

test('a removed camera leaves the export unless there is a custom voice reference', () => {
  const camera = 'rec-cam123-face.mp4';
  const script = recordingSceneModule({ ...take, voice: camera });
  const items: LaidItem[] = [{ id: 'audio', kind: 'sound', asset: camera, scene: take.id, at: 0, dur: 3 }];
  const exportCode = (code: string) => filmForExport({
    modules: [sceneCode(take.id, code), json(LAID_MODULE, serializeLaidRecord({ items, mutes: [] }))],
    assets: [mp4(camera), mp4('rec-cam123-1.mp4')], script: '',
  }, [], [{ key: take.id, filmDur: 3 }]);
  const clean = exportCode(script);
  assert.ok(!clean.modules.some((m) => m.text.includes(camera)));
  assert.deepEqual(clean.assets.map((asset) => asset.name), ['rec-cam123-1.mp4']);
  assert.equal(readRecordingModule(clean.modules.find((entry) => entry.name === sceneModuleName(take.id))!.text)?.voice, 'rec-cam123-1');
  assert.equal(exportCode(script + 'track(TAKE.voice);').assets.length, 2);
  const annotated = exportCode(script + 'kit.stage.dataset.label = "Desk";');
  assert.deepEqual(annotated.assets.map((asset) => asset.name), ['rec-cam123-1.mp4']);
  assert.ok(annotated.modules.some((entry) => entry.text.endsWith('kit.stage.dataset.label = "Desk";')));
  const withFace = recordingSceneModule({ ...take, voice: camera, face: { src: camera, x: 0.8, y: 0.2, w: 0.25 } });
  assert.equal(exportCode(withFace).assets.length, 2);
});

test('a source export checks both score keys and laid file intervals', () => {
  const items = [laid('shown', 'desk', { at: 1, from: 1, kind: 'video', asset: 'shot.mp4', said: speech, lang: 'en' }), laid('dropped', 'desk', { at: 0 })];
  const film = {
    modules: [json(LAID_MODULE, serializeLaidRecord({ items, mutes: [{ scene: 'desk', asset: 'shot.mp4' }] }))],
    assets: [mp4('shot.mp4'), mp4('hit.sound.mp4'), mp4('unused.sound.mp4')],
    script: 'S.fx("@hit");',
  };
  const exported = filmForExport(film, [], [middle]);
  const record = parseLaidRecord(module(exported.modules, LAID_MODULE).text);
  assert.deepEqual(record.items.map((item) => item.id), ['shown']);
  assert.deepEqual(record.items[0]?.said, speech.slice(1, 3));
  assert.equal(record.mutes.length, 1);
  assert.deepEqual(exported.assets.map((asset) => asset.name), ['shot.mp4', 'hit.sound.mp4']);
});

test('a scene added by hand and hidden is exported as an empty scene with no name, and what was on it goes', () => {
  const film = {
    script: 'window.CUT = kit.scenes();',
    modules: [
      scenes([
        { id: 'intro', dur: 3 },
        { id: 'video-aaaaaa', dur: 4, name: 'Video', desc: 'The beach' },
        { id: 'outro', dur: 2 },
      ]),
      recut([{ target: { by: 'id', id: 'video-aaaaaa' }, gone: { was: filmSeconds(4) }, name: { was: 'Video', v: 'Beach clip' } }]),
      sceneCode('video-aaaaaa', videoSceneModule('video-aaaaaa')),
      json(HAND_TITLES_MODULE, serializeHandTitles([title('t1', 'intro'), title('t2', 'video-aaaaaa')])),
      json(
        LAID_MODULE,
        serializeLaidRecord({
          items: [laid('l1', 'intro'), laid('l2', 'video-aaaaaa'), { id: 's1', kind: 'sound', asset: 'video-aaaaaa.mp4', scene: 'outro', at: 0, dur: 1, of: 'video-aaaaaa' }],
          mutes: [{ scene: 'video-aaaaaa', asset: 'video-aaaaaa.mp4' }],
        }),
      ),
    ],
    assets: [mp4('video-aaaaaa.mp4'), { name: 'logo.png', ref: '_blob/logo', mime: 'image/png' } satisfies FilmAsset],
  };
  const played = [{ key: 'intro' }, { key: 'outro' }];
  const out = filmForExport(film, [], played);
  assert.equal(module(out.modules, sceneModuleName('video-aaaaaa')).text, blankSceneModule('video-aaaaaa'));
  const listed = JSON.parse(module(out.modules, SCENES_MODULE).text).scenes;
  assert.deepEqual(listed[1], { id: 'video-aaaaaa', dur: 4, name: 'video-aaaaaa' });
  assert.equal(parseRecutRecord(module(out.modules, RECUT_MODULE).text).scenes[0]?.name, undefined);
  assert.deepEqual(parseHandTitles(module(out.modules, HAND_TITLES_MODULE).text).map((each) => each.id), ['t1']);
  const record = parseLaidRecord(module(out.modules, LAID_MODULE).text);
  assert.deepEqual(record.items.map((item) => item.id), ['l1']);
  assert.deepEqual(record.mutes, []);
  assert.deepEqual(out.assets.map((asset) => asset.name), ['logo.png']);
});

test('a clip split in two keeps only the captions said in the piece that still plays', () => {
  const said: SaidLine[] = [
    { at: 0.5, dur: 1, text: 'First' },
    { at: 3.5, dur: 1, text: 'Across' },
    { at: 6, dur: 1, text: 'Later' },
  ];
  const whole = videoSceneModule('video-aaaaaa', { said });
  const second = withClipFrom(withSceneId(whole, 'video-aaaaaa', 'video-aaaaaa-2'), 4);
  const modules = [
    scenes([
      { id: 'video-aaaaaa', dur: 4 },
      { id: 'video-aaaaaa-2', dur: 4 },
      { id: 'outro', dur: 2 },
    ]),
    recut([{ target: { by: 'id', id: 'video-aaaaaa-2' }, gone: { was: filmSeconds(4) } }]),
    sceneCode('video-aaaaaa', whole),
    sceneCode('video-aaaaaa-2', second),
  ];
  const cut = cutForExport(modules, [{ key: 'video-aaaaaa' }, { key: 'outro' }], () => 'video/mp4');
  const kept = readSaidLine(module(cut.modules, sceneModuleName('video-aaaaaa')).text);
  assert.deepEqual(kept?.lines.map((line) => line.text), ['First', 'Across']);
  assert.equal(module(cut.modules, sceneModuleName('video-aaaaaa-2')).text, blankSceneModule('video-aaaaaa-2'));
  // The file still plays in the first piece: it is not given up.
  assert.ok(filmForExport({ script: '', modules, assets: [mp4('video-aaaaaa.mp4')] }, [], [{ key: 'video-aaaaaa' }, { key: 'outro' }]).assets.length === 1);
});

test('a film in chapters, or one with nothing hidden, is exported as it is', () => {
  const modules = [scenes([{ id: 'intro', dur: 3 }]), json(HAND_TITLES_MODULE, serializeHandTitles([title('t1', 'gone')]))];
  assert.deepEqual(cutForExport(modules, [{ key: null }], () => undefined).modules, modules);
  const cut = cutForExport(modules, [{ key: 'intro' }], () => undefined);
  assert.equal(module(cut.modules, HAND_TITLES_MODULE).text, modules[1]?.text);
  assert.equal(cut.leftFiles.size, 0);
});
