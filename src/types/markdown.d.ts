/** A Markdown file imported as its text: esbuild's text loader in the build, scripts/jest-markdown-transform.mjs in jest. */
declare module '*.md' {
  const text: string;
  export default text;
}
