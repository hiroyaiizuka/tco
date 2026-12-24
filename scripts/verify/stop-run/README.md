# 会話を指定した停止の比較

Actions の **Stop run and timer** で比較する。専用枝への push で実行し、workflow が main に入った後は `gh workflow run stop-run.yml --ref <検証する枝>` で再実行できる。Actions の head SHA と [run.sh](run.sh) の `fixed` を記録する。手元では起動しない。

## 比べる版

| run.sh の名前 | 中身 |
| --- | --- |
| `base` | `--run` の停止を直す前の tco（`bbdc6263`。#80 の固定版と `src/` が同じ） |
| `main` | この変更に取り込んだ main の tco（`79b57d08`。公開版の受け口が返す拒否を読める） |
| `old` | TaskChute 3.1.10 |
| `public` | TaskChute 3.1.12（公開版。`stop-run-timer` を知らない） |
| `fixed` | TaskChute の release/3.2.0 の `30e4959d`（PR #494 が入った先端。未公開。`stop-run-timer` を知る） |

| artifact `stop-run` のログ | tco | プラグイン |
| --- | --- | --- |
| `legacy.log`・`legacy-main.log` | `base`・`main` | `old` |
| `legacy-main-public.log` | `main` | `public` |
| `unsupported.log`・`unsupported-public.log` | 検証する枝 | `old`・`public` |
| `old-sender.log`・`old-sender-main.log` | `base`・`main` | `fixed` |
| `fixed.log` | 検証する枝 | `fixed` |

## 読み方

1. 8組の全部の入力で、送信（`calls`）、停止要求（`requested`）、ハンドル呼び出し（`stopped`）、完了ログ呼び出し（`logs`）、保存後の再読（`left`）、応答（`reply`）、tco の答え（`result`・`code`）を照合する。タスク単位の停止要求（`reservations`）が0件であることは、旧版同士（`legacy` で始まる3組）を除く5組で照合する。期待値は [replay.mjs](replay.mjs) の中で2つに分けてある。
   - 決まりから書いた物（`fixedReceiver`・`unknownRequest`・`oldRules`）。新しい受け口と新 tco の合否はこれだけで決まる。
   - 公開版の不具合の記録（`defectsOf3110`・`defectsOf3112`）。Actions の run 51544547950（`Later` の例は run 51550058011）で観測した値を写した。正しい動きではなく、B やその計測が止まる・消える、答えが実際と違う、という記録。
2. 入力は21例。A を指定して止める間に、同じタスクで B が始まる時点を変える。
   - `normal`・`background`：B は始まらない。A の会話と計測が止まる。
   - `closing`：前の回の CLI は終わり、その端末がまだ閉じている途中（`stopping`）。その回は数えず、A の会話と計測が止まる。
   - `otherRun`・`settled`：送信前に tco が答える（`run_replaced`・`not_running`）。
   - `replace`・`sameRow`・`turn`：照会の後に交代する。`sameRow` は行の ID を再利用するので開始時刻も見る。`turn` は同じ会話で次の回へ進む。
   - `blind`：背景画面の準備中に交代する。
   - `lost`・`timerOnly`・`noTimerB`：照会の時に A の AI は終わっていて、iA だけが残っている。`lost`・`timerOnly` は、照会で計測を読む間に iB が保存される（`timerOnly` は iA が画面外）。`noTimerB` は、照会の後に B の会話だけが始まる。新 tco は送信前に `run_replaced` で断る。
   - `absent`・`hidden`・`visible`：A の計測をログに書く間に、A の AI が自分で終わって B が始まる。`hidden` の iB は同日の画面外に保存される。受け口は A の計測だけを止めて終え、B は続くので、`fixed` の答えは `ok`。
   - `ended`：照会の時に A の AI は終わっていて、計測だけが残る。新 tco は送信前に `run_replaced` で断り、計測は残る。旧 tco は送り、3.1.x は計測を完了し、新しい受け口は断る。
   - 名前の終わりが `Later` の4例：同じ場面で、照会の後に A の AI が終わる（`lostLater`・`timerOnlyLater`・`noTimerBLater` は、その後に B へ交代する）。新 tco も送り、新しい受け口が `run_replaced` で断って、計測は残る。
   - `replayed`：停止中の A の行で、AI の開始より後に計測が再び始まった。`fixed` は `run_replaced` で断り、その計測は残る。
3. プラグインからの `run_replaced` を、`base` は `internal_error`、`main` と検証する枝は `conflict` に分類する。
4. [#80 の固定版](https://github.com/hiroyaiizuka/tco/tree/84a3fadb6091b5f9645afe125192ffbd1c6fc1f3/.agents/skills/ai-stop-timer) を別のチェックアウトでそのまま実行する。`control/results.log` に `verified 8`、`control/replay.log` に `restored 18` が残る。旧版で成功する検査には既知の誤停止の再現も含まれる。
5. [model.mjs](model.mjs) は同じ TLA-ts で、実関数の各書き込み、ログ、停止、応答時の観測を固定モデルの5条件と照合する。同じ行の別の開始時刻を iB として区別する。旧版の `timerOnly`、`noTimerB`、`lost` がそれぞれ ProtectTimer、ProtectRun、KeepSavedB に違反し、`fixed` の観測がすべて通ることを確認する。`replayed` は固定モデルに対応する状態が無いので、[replay.mjs](replay.mjs) の照合だけで見る。

## 限界

網羅探索は #80 の旧版と仮説に限る。`fixed` は観測した状態の検査で、全割り込み順の証明ではない。URI 配送、時計、ノート、画面準備、Vault adapter、ログ書込先、停止ハンドルは代役。実機での発生率や実プロセス終了は測らない。ゴール・プロジェクトの壁打ちで、AI の終了に合わせてプラグインが計測を止める動き（`sessionTaskEnd.ts`）は読み込まないので、見ていない。チャットの会話と、AI だけを先に止めた後の要求は、受け口の試験（PR #494 の `tests/features/ai-task/uri/`）で見る。固定版3.1.3のライセンス拒否は Check の plugin-e2e で別に調べる。

#80 をそのまま合流すると、旧手順は `Recheck sync for src/services/AiControlService.ts` で停止する。旧手順の抽出関数、故障対照、期待する送信と応答は旧版用。同期 SHA だけを進めず、対象が変わったときは両製品の差分と観測箇所を突き合わせ、固定版の対照と現行版の比較を両方実行する。
