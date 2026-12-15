// 毎日の lint。@eslint/js と typescript-eslint の推奨に、整形のルール（@stylistic）を足したもの。
// `npm run format`、Claude の編集後フック、コミット前フックが、ここに書いたルールで eslint --fix をかける。
// 整形は既存のコードに合わせて 2 スペース・シングルクォート・セミコロンあり。
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import stylistic from '@stylistic/eslint-plugin';

export default tseslint.config(
  {
    ignores: [
      'dist/',
      'node_modules/',
      'coverage/',
      'e2e-results/',
      'artifacts/',
      'test-vault/',
      'tmp/',
      'memory/',
      '**/*.mjs',
      'jest.config.ts',
      'jest.e2e.config.ts',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  {
    files: ['src/**/*.ts', 'tests/**/*.ts', 'e2e/**/*.ts', 'e2e-plugin/**/*.ts'],
    ...stylistic.configs.customize({
      indent: 2,
      quotes: 'single',
      semi: true,
      braceStyle: '1tbs',
      arrowParens: false,
      commaDangle: 'always-multiline',
    }),
  },
  {
    // 既存のコードに合わせる：二項演算子は行末に置き、引数 1 つの矢印関数は括弧を付けない。
    files: ['src/**/*.ts', 'tests/**/*.ts', 'e2e/**/*.ts', 'e2e-plugin/**/*.ts'],
    rules: {
      '@stylistic/operator-linebreak': ['error', 'after', { overrides: { '?': 'before', ':': 'before' } }],
      '@stylistic/arrow-parens': ['error', 'as-needed'],
    },
  },
  {
    // gray-matter を呼ぶのは src/utils/grayMatter.ts だけ（frontmatter は YAML だけを受ける）。
    files: ['src/**/*.ts'],
    ignores: ['src/utils/grayMatter.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{ group: ['gray-matter', 'gray-matter/**'], message: 'src/utils/grayMatter.ts の readGrayMatter を使う。' }],
      }],
      'no-restricted-syntax': ['error', {
        selector: 'ImportExpression[source.value=/^gray-matter/]',
        message: 'src/utils/grayMatter.ts の readGrayMatter を使う。',
      }],
    },
  },
);
