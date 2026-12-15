import { readFileSync, writeFileSync } from 'node:fs';
import { SETTINGS_PATH } from '../../src/services/SettingsService';
import { findMarkedTask } from '../../src/services/markedTask';
import { TcoError } from '../../src/utils/tcoError';
import { at, ExecutionSandbox } from './execution-sandbox';
import { cli } from './externalHarness';

const MON = '2026-12-14';
const MARKER = { source: 'gcal', id: 'abc' };
const BOM = '﻿';
const BAD_BYTES = [0xff, 0x80, 0xc0];

/** Whether the bytes are UTF-8, told apart from tco's code: Node's lossy decoding changes any other bytes. */
const isUtf8 = (bytes: Buffer): boolean => Buffer.from(bytes.toString('utf-8'), 'utf-8').equals(bytes);

/**
 * The note a marked add made, with a body, in each shape a person's editor or sync may leave it (CRLF, a BOM), and one
 * byte of it at a time turned into a byte that is not UTF-8: the lookup either finds the note or stops, never answers
 * that the marker is not there (the add would make the item again), and finds it when the byte is in the body.
 */
describe('tco add --source / --source-id: one byte that is not UTF-8 anywhere in the note it made', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  it('finds the note or stops at every byte, and finds it at every byte of the body', async () => {
    await box.write(SETTINGS_PATH, JSON.stringify({ locationMode: 'specifiedFolder', specifiedFolder: 'Bytes' }));
    const { body } = await cli(box, 'add', '予定', '--date', MON, '--time', '09:30', '--source', MARKER.source, '--source-id', MARKER.id);
    const path = box.path(body.filePath as string);
    const made = `${readFileSync(path, 'utf-8')}会議のメモ\n- 資料を読む\n`;
    const loader = (await box.services()).taskLoaderService;
    const lookUp = async (bytes: Buffer): Promise<string> => {
      writeFileSync(path, bytes);
      try {
        const found = await findMarkedTask(loader, MARKER, MON, at(MON, '08:00'));
        return found?.task.filePath === body.filePath ? 'found' : 'not there';
      } catch (err) {
        if (err instanceof TcoError && err.code === 'io_error') return 'stopped';
        throw err;
      }
    };

    const wrong: string[] = [];
    const looked = { frontmatter: 0, body: 0 };
    for (const [shape, eol, bom] of [['LF', '\n', ''], ['CRLF', '\r\n', ''], ['BOM LF', '\n', BOM], ['BOM CRLF', '\r\n', BOM]]) {
      const text = bom + made.replace(/\n/gu, eol);
      const closing = `${eol}---${eol}`;
      const bodyStart = Buffer.byteLength(text.slice(0, text.indexOf(closing) + closing.length));
      const note = Buffer.from(text, 'utf-8');
      expect(await lookUp(note)).toBe('found');
      for (let at = 0; at < note.length; at++) {
        for (const bad of BAD_BYTES) {
          const broken = Buffer.from(note);
          broken[at] = bad;
          if (isUtf8(broken)) continue;
          const inBody = at >= bodyStart;
          looked[inBody ? 'body' : 'frontmatter']++;
          const answer = await lookUp(broken);
          if (inBody ? answer !== 'found' : answer === 'not there') wrong.push(`${shape}: byte ${at} → 0x${bad.toString(16)}: ${answer}`);
        }
      }
    }

    expect(wrong).toEqual([]);
    expect(looked.frontmatter).toBeGreaterThan(0);
    expect(looked.body).toBeGreaterThan(0);
  }, 120_000);
});
