# 開発者向け：ソースから入れる・開発する

tco そのものを直す人向けです。使うだけなら [README](../README.md) の入れ方で足ります。開発の決まりは [AGENTS.md](../AGENTS.md)、検証の手順は [harness.md](harness.md)、版を上げて npm に出す手順は [harness.md の「リリース手順」](harness.md#リリース手順) にあります。

## Prerequisites

- Node.js 18 以上（開発は 22。`.nvmrc`）
- npm
- [Obsidian](https://obsidian.md/) と [TaskChute for Obsidian](https://github.com/hiroyaiizuka/taskchute-for-obsidian) プラグインがインストール済みの Vault

## Install from source

```bash
git clone https://github.com/hiroyaiizuka/tco.git
cd tco
npm install
npm run build
```

## `npm link` でどこからでも打てるようにする

ビルド後、`npm link` でシステム全体から `tco` コマンドを利用可能にします。npm で入れた `@hiroyaiizuka/tco` は link に置き換わり、`npm install -g @hiroyaiizuka/tco` で npm の版に戻ります。パッケージの名前が `tco` だった頃の版を link していたら、先に `npm rm -g tco` で外します（残っていると、`npm link` も `npm install -g` も `bin/tco` の `EEXIST` で止まります）。依存の版が変わった後は、`npm ci` で `node_modules` を `package-lock.json` に揃えてからビルドします（違うとビルドが `run npm ci` で止まります）。

```bash
npm link
tco --help
```

この repo のオーナーの Mac では、`tco` は nodenv に手で張ったリンクで本番（`~/tco`）を指しています。そこでは `npm link` も `npm rm -g tco` も打ちません（本番へのリンクに当たるか、外してしまいます）。本番の更新は [harness.md の「リリース手順」](harness.md#リリース手順) の 8 です。

Claude Code のスキルは、clone したフォルダから写せます（中身は README の「[Claude Code に使い方を教える](../README.md#claude-code-に使い方を教える)」と同じ）。

```bash
mkdir -p ~/.claude/skills/tco && cp skills/SKILL.md ~/.claude/skills/tco/SKILL.md
```

## Development

開発者向けの決まりは [AGENTS.md](../AGENTS.md) と `docs/` にあります。開発と CI の Node は 22（`.nvmrc`）。

```bash
# 依存関係のインストールと、コミット前フックの有効化
npm ci
npm run hooks:install

# 開発モード（ファイル変更を監視して自動ビルド）
npm run dev

# まとめて確かめる（lint → 型チェック → テスト → ビルド）
npm run check

# CLI E2E（ビルドしてから、一時フォルダに複製した見本 Vault に対して dist/tco.js を動かす）
npm run test:e2e

# 整形（eslint --fix）
npm run format
```

試すときは本物の Vault を使わず、`--vault` に一時フォルダの見本 Vault を渡してください（手順は [harness.md](harness.md)）。
