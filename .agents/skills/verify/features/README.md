# tco の機能の地図

使う場面ごとに1ファイル。どの入口（コマンド）で、何がどこに残るかと、確かめ方を書く。[実行手順](../SKILL.md)

各ページの「Driving it」にある `tco` の囲みは、そのまま動く。`scripts/verify/check.sh map <名前>` が見本 Vault の複製で上から実行し、終了コード・出力・変わったファイルを囲みのとおりか照合し、ページの文に2語以上で書いたコマンド（`edit <taskId>` など）とそのオプションの実在も見る。名前を省くと全部を通し、目次とファイルの一致、下の「主なコマンド」の列、囲みに出てこないコマンドが無いかも見る。

| 場面 | 主なコマンド | 到達点 |
| --- | --- | --- |
| [今日の一覧と検索](today.md) | `today` `list` `show` | 今日やる物・実行中・タスク1つの全容を、書かずに読む |
| [追加・編集・移動・複製・削除・戻す](edit.md) | `add` `edit` `move` `duplicate` `delete` `restore` | タスクノートと、その日の状態のファイルが変わる |
| [ルーチンとリマインダー](routine.md) | `routinize` `remind` | 繰り返しの決まりと知らせる時刻がノートに残る |
| [計測を始める・止める・やり直す](timer.md) | `start` `stop` `reset` | running から done へ移り、実行ログは1件 |
| [実行中のコメント](comment.md) | `comment` | タイマーと完了行に同じコメント |
| [実行の記録とレビュー](review.md) | `log` `review` | 終えた実行に、感想と集中度・元気度が残る |
| [ゴール](goal.md) | `goal` `context` | ゴールのノートと、タスクが何のためかの道筋 |
| [プロジェクト](project.md) | `project` | プロジェクトのノートと、AI への指示の部屋 |
| [AI の会話を始める・止める・閉じる](ai-run.md) | `ai start` `ai stop` `ai close` | 起動中の Obsidian に渡す依頼 |
| [AI の終わりを待つ・報告する・ログ](ai-result.md) | `ai wait` `ai report` `ai logs` | 終わり方・要約・費用を読む |
| [AI の予定と連動](ai-schedule.md) | `ai schedule` `ai link` `ai unlink` | 予約した時刻と、人のタスクとのつながりがノートに残る |
| [人への質問](ask.md) | `ask` | 質問のノートが1件でき、回答を待てる |
| [外の予定の取り込み](add.md) | `add --source --source-id` | 同日の再試行は1件、別日は別の1件 |
| [書き込み予定](preview.md) | `add --dry-run` | 作成予定だけが出る。手元の preview はここまで |
| [初期設定と確認](setup.md) | `init` `doctor` | 使う Vault が `~/.tcorc` に残り、書き先を確かめる |
| [組み込みの手引き](guides.md) | `skills list` `skills get` | AI 向けの使い方を、Vault なしで読む |

この地図が見るのはファイルまで。TaskChute の画面に出るかは、ここでは合格にしない。
