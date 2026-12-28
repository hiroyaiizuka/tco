import type { Config } from 'jest';

// CLI E2E：ビルド済みの dist/tco.js を、一時フォルダの見本 Vault に対して子プロセスで動かす。
// `npm run test:e2e` が先に build してから回す。
const config: Config = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/e2e'],
  testMatch: ['**/*.test.ts'],
  setupFiles: ['<rootDir>/e2e/setup-midnight.ts'],
  moduleFileExtensions: ['ts', 'js', 'json'],
  transform: {
    '^.+\\.ts$': ['ts-jest', {
      tsconfig: 'tsconfig.test.json',
      useESM: false,
    }],
  },
};

export default config;
