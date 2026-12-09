// Jest の変換：Markdown を、その本文の文字列を返すモジュールにする（ビルドの esbuild の text loader と同じ）。
export default {
  process(sourceText) {
    return { code: `module.exports = ${JSON.stringify(sourceText)};` };
  },
};
