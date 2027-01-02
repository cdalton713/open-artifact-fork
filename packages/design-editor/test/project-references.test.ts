import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renamedParts } from '../src/lib/project-paths.ts';
import { redirectFiles } from '../src/lib/project-references.ts';
import { remapBoardReferences } from '../src/lib/clipboard-data.ts';

test('folder substitutions use the remaining capacity and consume only growth', () => {
  const paths = new Map([['art/', 'renamed/'], ['plain.css', 'x.css']]);
  const budget = { left: 7 };
  assert.equal(redirectFiles('art/image.JPG plain.css art/video.M4V', paths, new Set(), budget),
    'renamed/image.JPG x.css art/video.M4V');
  assert.equal(budget.left, 3);
  const files = ['poster.SVG', 'cut.Mov', 'sub/Sound.OGG', 'widget.tsx', 'paint.gLTF', 'a.ZIP', 'bad.js()', 'view.jpegish'];
  assert.deepEqual(files.map(file => redirectFiles('art/' + file, paths)),
    files.map((file, i) => (i < 5 ? 'renamed/' : 'art/') + file));
  assert.equal(redirectFiles('@art/a.svg chart/a.mov art/stem-a1n9 art/"', paths), '@art/a.svg chart/a.mov renamed/stem-a1n9 renamed/"');
});

test('a file wins over its basename, respects ambiguity and leaves similar names alone', () => {
  const files = new Map([['banner.png', 'new.png'], ['assets/banner.png', 'img/pic.png'], ['tool.js', '/setup.js']]);
  const names = new Set(['banner.png']);
  assert.equal(redirectFiles('banner.png ./assets/banner.png?v=2 sub/banner.png ./tool.js', files, names),
    'new.png ./img/pic.png?v=2 sub/banner.png /setup.js');
  const unchanged = 'x-banner.png banner.png.old banner.png2 foo.banner.png other.png tool.jsx';
  assert.equal(redirectFiles(unchanged, files), unchanged);
});

test('a copy redirects assets in styles and scripts and does not rename visible text', () => {
  const files = new Map([['photo.png', 'tile.png'], ['kit/', 'lib/'], ['b.dc.html', 'next.dc.html']]);
  const input = '<x-dc><helmet><style>.box{background:url(photo.png)}</style></helmet><img src="kit/team.JPG"><a href="b.dc.html">photo.png</a></x-dc>' +
    '<script data-dc-script>const next = "b.dc.html";</script>';
  const copied = remapBoardReferences(input, 'a.dc.html', files);
  assert.match(copied, /url\(tile.png\)/);
  assert.match(copied, /src="lib\/team.JPG"/);
  assert.match(copied, /href="next.dc.html">photo.png/);
  assert.match(copied, /const next = "next.dc.html"/);
});

test('references written as a folder, a URL and a separate filename share the paste budget', () => {
  const files = new Map([['Blue sky/Round 1.dc.html', 'folder1/Artboard-x1y2.dc.html']]);
  const parts = renamedParts(files);
  const input = '<x-dc><p>Blue sky/</p></x-dc><script>const base="Blue%20sky/", file="Round%201.dc.html", url="Blue%20sky/Round%201.dc.html#next";</script>';
  const changed = remapBoardReferences(input, 'home.dc.html', files, parts, { left: 30 });
  assert.equal(changed, '<x-dc><p>Blue sky/</p></x-dc><script>const base="folder1/", file="Artboard-x1y2.dc.html", url="folder1/Artboard-x1y2.dc.html#next";</script>');
  const budget = { left: 4 };
  const limited = remapBoardReferences(input, 'home.dc.html', files, parts, budget);
  assert.equal(budget.left, 0);
  assert.ok(limited.includes('url="Blue%20sky/Round%201.dc.html#next"'));
});

test('a filename starting with a percent escape or an at sign can head a link', () => {
  const renamed = new Map([['\u6587.dc.html', 'new.dc.html'], ['\u6587/\u7b80.dc.html', 'f/v.dc.html'], ['@Then.dc.html', 'later.dc.html']]);
  const parts = renamedParts(renamed);
  for (const [path, name] of renamed) {
    const body = '<x-dc><p>First</p></x-dc><script>const jump="' + encodeURI(path) + '"</script>';
    assert.equal(remapBoardReferences(body, 'start.dc.html', renamed, parts), body.replace(encodeURI(path), name));
  }
});
