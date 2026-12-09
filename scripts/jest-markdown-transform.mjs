// Jest の変換：Markdown を、その本文の文字列を返すモジュールにする（ビルドの esbuild の text loader と同じ）。
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Jest のキャッシュの鍵は変換の中身を含まないので、この変換を直した時に古い結果が残らないよう自分で足す。
const self = readFileSync(new URL(import.meta.url));

export default {
  getCacheKey(sourceText) {
    return createHash('sha256').update(self).update(sourceText).digest('hex');
  },
  process(sourceText) {
    return { code: `module.exports = ${JSON.stringify(sourceText)};` };
  },
};
