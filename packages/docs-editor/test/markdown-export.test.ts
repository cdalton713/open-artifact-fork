import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filesInZip, saveMarkdown } from '../src/topbar/markdown-export.ts';

/** The end of a zip that holds `count` files. */
function zipEnd(count: number, comment = ''): Uint8Array {
  const bytes = new Uint8Array(40 + comment.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(18, 0x06054b50, true);
  view.setUint16(26, count, true);
  view.setUint16(28, count, true);
  view.setUint16(38, comment.length, true);
  bytes.set(new TextEncoder().encode(comment), 40);
  return bytes;
}

const refused = (code: string) => Object.assign(new Error(code), { code });

/** A host that fails as told: `makes` and `saves` hold the refusal of a file with pictures. */
function host({ makes, saves, zip = true }: { makes?: unknown; saves?: unknown; zip?: boolean } = {}) {
  const calls: string[] = [];
  return {
    calls,
    make: async (pictures: boolean) => {
      calls.push(`make ${pictures}`);
      if (pictures && makes) throw makes;
      return pictures && zip ? { name: 'Notes.zip', mime: 'application/zip', bytes: zipEnd(3) } : { name: 'Notes.md', mime: 'text/markdown; charset=utf-8', bytes: new Uint8Array(4) };
    },
    save: async (file: { name: string }) => {
      calls.push(`save ${file.name}`);
      if (saves) {
        const error = saves;
        saves = undefined;
        throw error;
      }
      return file.name;
    },
  };
}

describe('the files in a zip', () => {
  it('counts them from the end of the file', () => {
    assert.equal(filesInZip(zipEnd(3)), 3);
    assert.equal(filesInZip(zipEnd(300, 'a note after it')), 300);
    const inside = new Uint8Array(100);
    inside.set(zipEnd(2), 60);
    assert.equal(filesInZip(inside.subarray(60)), 2);
  });

  it('knows what is no zip', () => {
    assert.equal(filesInZip(new Uint8Array(0)), null);
    assert.equal(filesInZip(new TextEncoder().encode('# Notes\n\nNothing packed here, only words.\n')), null);
  });
});

describe('saving Markdown', () => {
  it('takes the pictures along, and says how many files that made', async () => {
    const { calls, make, save } = host();
    assert.deepEqual(await saveMarkdown(make, save), { file: await make(true), saved: 'Notes.zip', zipped: 3 });
    assert.deepEqual(calls.slice(0, 2), ['make true', 'save Notes.zip']);
  });

  it('counts nothing where there was no picture to take, or a host that takes none', async () => {
    const { make, save } = host({ zip: false });
    const { file, zipped } = await saveMarkdown(make, save);
    assert.deepEqual([file.name, zipped], ['Notes.md', 0]);
  });

  it('asks for one file at once when the person did', async () => {
    const { calls, make, save } = host();
    assert.equal((await saveMarkdown(make, save, false)).zipped, 0);
    assert.deepEqual(calls, ['make false', 'save Notes.md']);
  });

  it('tries again without them when the file can’t be made, or the host won’t save it', async () => {
    for (const makes of [refused('too_large'), refused('unavailable'), refused('failed'), new Error('broke')]) {
      const { calls, make, save } = host({ makes });
      assert.equal((await saveMarkdown(make, save)).saved, 'Notes.md');
      assert.deepEqual(calls, ['make true', 'make false', 'save Notes.md']);
    }
    for (const saves of [refused('too_large'), refused('extension_not_enabled'), refused('invalid'), refused('unavailable')]) {
      const { calls, make, save } = host({ saves });
      assert.equal((await saveMarkdown(make, save)).saved, 'Notes.md');
      assert.deepEqual(calls, ['make true', 'save Notes.zip', 'make false', 'save Notes.md']);
    }
  });

  it('does not where the words alone would be refused too, or the person said no', async () => {
    for (const code of ['not_writer', 'not_granted', 'no_tab', 'no_node', 'not_found', 'not_a_doc', 'rate_limited', 'aborted']) {
      const { calls, make, save } = host({ makes: refused(code) });
      await assert.rejects(saveMarkdown(make, save), { code });
      assert.deepEqual(calls, ['make true']);
    }
    for (const code of ['not_writer', 'not_granted', 'declined', 'rate_limited', 'host_unavailable']) {
      const { calls, make, save } = host({ saves: refused(code) });
      await assert.rejects(saveMarkdown(make, save), { code });
      assert.deepEqual(calls, ['make true', 'save Notes.zip']);
    }
  });

  it('does not make the same words twice', async () => {
    const plain = host({ zip: false, saves: refused('unavailable') });
    await assert.rejects(saveMarkdown(plain.make, plain.save), { code: 'unavailable' });
    assert.deepEqual(plain.calls, ['make true', 'save Notes.md']);
  });
});
