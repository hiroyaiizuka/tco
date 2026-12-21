# 会話を指定した停止の比較

Actions の **Stop run and timer** で比較する。専用枝への push で実行し、workflow が main に入った後は `gh workflow run stop-run.yml --ref <検証する枝>` で再実行できる。Actions の head SHA と [run.sh](run.sh) の `fixed` を記録する。手元では起動しない。

1. artifact `stop-run` の `legacy.log` は旧版同士、`unsupported.log` は新 tco と旧プラグイン、`old-sender.log` は旧 tco と新プラグイン、`fixed.log` は両修正版。各行で送信、停止要求、ハンドル呼び出し、タスク単位の停止要求、完了ログ呼び出し、保存後の再読、応答を照合する。
2. `normal` と `background` は A のみ停止。`blind` は背景画面の準備中、`absent` はログ保存時に B が開始する。`lost` は照会途中、`hidden` はログ保存時に同日画面外の iB を保存する。`sameRow` は行の ID を再利用するため、開始時刻も確認する。`turn` は同じ会話で次の回へ進む。旧 tco はプラグインからの `run_replaced` を `internal_error` に分類する。
3. [#80 の固定版](https://github.com/hiroyaiizuka/tco/tree/84a3fadb6091b5f9645afe125192ffbd1c6fc1f3/.agents/skills/ai-stop-timer) を別のチェックアウトでそのまま実行する。`control/results.log` に `verified 8`、`control/replay.log` に `restored 18` が残る。旧版で成功する検査には既知の誤停止の再現も含まれる。
4. [model.mjs](model.mjs) は同じ TLA-ts で、実関数の各書き込み、ログ、停止、応答時の観測を固定モデルの5条件と照合する。同じ行の別の開始時刻を iB として区別する。旧版の `timerOnly`、`noTimerB`、`lost` がそれぞれ ProtectTimer、ProtectRun、KeepSavedB に違反し、修正版の観測がすべて通ることを確認する。

網羅探索は #80 の旧版と仮説に限る。修正版は観測した状態の検査で、全割り込み順の証明ではない。URI 配送、時計、ノート、画面準備、Vault adapter、ログ書込先、停止ハンドルは代役。実機での発生率や実プロセス終了は測らない。固定版3.1.3のライセンス拒否は Check の plugin-e2e で別に調べる。

#80 をそのまま合流すると、旧手順は `Recheck sync for src/services/AiControlService.ts` で停止する。旧手順の抽出関数、故障対照、期待する送信と応答は旧版用。同期 SHA だけを進めず、対象が変わったときは両製品の差分と観測箇所を突き合わせ、固定版の対照と現行版の比較を両方実行する。
