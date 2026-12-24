# AI の会話を始める・止める・閉じる

## Sub-features

AI タスクを今すぐ始める。動いている AI を止める。終わった AI のタブを閉じる。どれも、起動中の Obsidian（TaskChute）に `obsidian://taskchute` の依頼を渡し、返事を読む。

## How to get to it (user POV)

`add <名前> --ai --prompt <指示>` で AI タスクを作り、返る taskId を使って `ai start <taskId>`、止めるなら `ai stop <taskId>`。終わったタブは `ai close` でまとめて閉じ、`ai close <taskId>` か `ai close --run <runId>` でそのタスクか実行の分だけ閉じる。渡す依頼を先に見るなら `--dry-run --json` の `plannedWrites`。

`ai stop --run <runId> --timer` は、指定した会話とその計測だけを止める。TaskChute 3.2.0 以降が要り、それより前は `unknown_op` で断って、何も止まらない。ゴール・プロジェクトの壁打ちでは、`--timer` が無くても、そのノートの計測が全部終わる。

## Driving it with scripts/verify/check.sh

`scripts/verify/check.sh map ai-run`

```tco
tco add 資料の下書き --ai --prompt 下書きを作る
  save taskId {ai}
  file TaskChute/Task/資料の下書き.md ai_task: true
tco add 請求の確認
  save taskId {human}
  file TaskChute/Task/請求の確認.md {human}
tco ai start {ai} --dry-run
  json plannedWrites.0.op uri
  json plannedWrites.0.path obsidian://taskchute?vault=vault&op=start-ai&requestId=<new requestId>&taskId={ai}
  json runId null
tco ai stop title:資料の下書き --dry-run
  json plannedWrites.0.path obsidian://taskchute?vault=vault&op=stop-ai&requestId=<new requestId>&taskId={ai}
tco ai stop --run ai-run-1 --timer --dry-run
  json op ai-status
  json plannedWrites.0.path obsidian://taskchute?vault=vault&op=ai-status&requestId=<new requestId>
tco ai close --dry-run
  json plannedWrites.0.path obsidian://taskchute?vault=vault&op=close-ai-tabs&requestId=<new requestId>&scope=task
  json closedCount 0
tco ai close {ai} --dry-run
  json plannedWrites.0.path obsidian://taskchute?vault=vault&op=close-ai-tabs&requestId=<new requestId>&taskId={ai}&scope=task
tco ai start {human} --dry-run
  exit 1
  json code ai_task
tco start {ai}
  exit 1
  json code ai_task
tco ai stop {human} --dry-run
  exit 1
  json code ai_task
tco ai stop --dry-run
  exit 1
  json code invalid_argument
tco ai close {ai} --run ai-run-1 --dry-run
  exit 1
  json code invalid_argument
```

未確認：`--dry-run` なしで、本当に始まる・止まる・閉じること。この検査は `TCO_DISABLE_LIVE_URI=1` を立て、Obsidian に依頼を渡さない。CI の `plugin-e2e` ジョブの `e2e-plugin/specs/ai-control.spec.ts` が見るのは `ai start` だけ。依頼を本物のプラグインに渡し、ライセンスが無いという返事（`unlicensed`）を tco が読んで exit 1 で終わり、返事のファイルを消すまで。AI が始まるところと、`ai stop`・`ai close` は、実機のテストが無い。`ai stop --run <runId> --timer` も本物の Obsidian では未確認で、比較の workflow（Stop run and timer）が、プラグインの停止のコードを画面や AI の代役につないで、止める途中で別の会話に替わっても指定した会話とその計測だけが止まるかまでを見ている。

## Gotchas

`--dry-run` は Obsidian に聞かないので、`ai close --dry-run` の `closedCount` はいつも 0 で、閉じるタブが無いという意味ではない。`ai stop --run <runId> --timer` の `plannedWrites` に出るのも、先に送る照会（`ai-status`）だけ。`ai close` の既定（`--scope task`）はタスクを持つ実行のタブとその横のタブが相手で、単独の端末も閉じるなら `--scope all`。Obsidian が閉じていれば、起動せずに `obsidian_not_running` で exit 1。15秒待って返事が無ければ `timeout` で exit 1 だが、渡した依頼は取り消されない。AI タスクに `start <taskId>` を打つと `ai_task` で断られる。AI を始めるのは `ai start`。
