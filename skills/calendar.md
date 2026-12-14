# カレンダーの予定を取り込む（tco add --source）

Google カレンダーなどの予定を、その日の TaskChute のタスクとして二重にならずに取り込む手順。予定の ID を目印としてノートに残すので、同じ日に何度取り込んでも 1 つにしかなりません。

tco はネットに出ません。Google のログインも鍵も持ちません。予定を読むのは AI がコネクタ（Google カレンダーの MCP など）で行い、tco は渡された予定をタスクのノートに書くだけです。全体の使い方と安全弁は `tco skills get tco` にあります。

## 1. 目印のしくみ

- `tco add` に `--source gcal --source-id <予定の ID>` を付けると、ノートの frontmatter の最後に `external_source: gcal` と `external_id: <予定の ID>` が書かれます。
- 同じ日に、同じ出どころと ID のタスクが既にあれば、何も書かずに成功（exit 0）し、`alreadyExists: true` とそのタスクの今の値（`taskId`・`name`・`filePath`・`date`・`scheduledTime`・`reminderTime`）を返します。渡した名前や時刻ではありません。新しく作った時は `alreadyExists: false` です。どちらも `externalSource` と `externalId` が付きます。
- `name` は TaskChute に出ている名前です（`title` があればそれ、無ければファイル名）。
- 出どころと ID は必ず対で付けます。Google カレンダーの出どころは `gcal` と書きます。綴りを変えると別の物として二重に入ります。
- ID は予定の `id` をそのまま、1 文字も変えずに渡します。大文字と小文字も別の ID です。
- 目印は `tco list <日付> --json` の各行と `tco show <taskId> --json` の `externalSource`・`externalId` で読めます。目印の無いタスクは `null` です。

## 2. 取り込みの流れ

1. 取り込む日を決め、AI がコネクタで**その日の**予定を読みます。
2. 予定の日付と時刻を、tco が動く機械のローカル時刻に直します。tco はタイムゾーンを持ちません。機械とカレンダーのタイムゾーンが違うと、日付ごとずれます。
3. その日のタスクを読み、予定と突き合わせます。

```sh
tco list 2026-12-14 --json
```

4. 下の 3 節の「飛ばす予定」を外し、残りの予定ごとに `--dry-run` を付けた `tco add` を打って、結果を人に見せます。

```sh
tco add "定例会議" --date 2026-12-14 --time 10:00 --estimate 60 --source gcal --source-id 7kq2m9v4qa1b_20261214T010000Z --dry-run --json
tco add "A社と打ち合わせ" --date 2026-12-14 --time 14:00 --estimate 30 --source gcal --source-id 3r8vd0c2kq5m --dry-run --json
```

`plannedWrites` に `create` が 1 件あれば新しく作る予定、`alreadyExists: true` で `plannedWrites` が空なら既にあります。

5. 人の OK をもらってから、同じコマンドを `--dry-run` 無しで、1 件ずつ順に打ちます。並べて同時には打ちません。

```sh
tco add "定例会議" --date 2026-12-14 --time 10:00 --estimate 60 --source gcal --source-id 7kq2m9v4qa1b_20261214T010000Z --json
tco add "A社と打ち合わせ" --date 2026-12-14 --time 14:00 --estimate 30 --source gcal --source-id 3r8vd0c2kq5m --json
```

6. 返った値を見て、下の 4 節のとおり後始末します。

書き方の決まり：

- `--date` は必ず書きます。書かないと、tco が動く機械の今日になります。
- `--time` は予定の開始、`--estimate` は開始から終わりまでの分です。
- リマインダーが欲しい時は `--remind <分>` を足します。

## 3. 飛ばす予定

- 終日の予定（開始が日付だけで、時刻の無い予定）。
- 本人が辞退した予定。
- 長さが 1440 分を超える予定。入れずに、どうするか人に聞きます。
- TaskChute から作った予定と、ルーチンで既にある予定。目印では見分けられません（プラグインの「Google カレンダーに登録」で作った予定には、TaskChute から来た印が入りません）。`tco list` の結果に同じ名前・同じ時刻のタスクがあれば飛ばします。
- 人が要らないと言った予定。`--dry-run` を見せた時点で外します。

## 4. 返った値の読み方と後始末

- くり返す予定は、回ごとの `id` をそのまま ID に使います。元の予定の ID を使い回しません（Google カレンダーなら、回の `id` は `7kq2m9v4qa1b_20261214T010000Z` のような形で、元の予定の ID は `recurringEventId` にあります）。
- 複数のカレンダーから読む時も、ID は予定の `id` をそのまま使います。同じ会議が 2 つのカレンダーに出ていても、タスクは 1 つになります。
- `alreadyExists: true` で返った `name`・`scheduledTime` が予定と大きく違う時は、別の予定と ID がぶつかったか、予定が変わったかです。直す前に人に見せます。
- 予定の時刻や長さが変わっていても、`tco add` は既にあるタスクを書き換えません。`tco edit` で直します。

```sh
tco edit <taskId> --time 10:30 --estimate 45 --dry-run --json
```

- `alreadyExists: true` なのに `tco list` に出ないタスクは、人がその日の一覧から消した物です。戻すかを人に聞き、戻すなら `tco restore` を打ちます。

```sh
tco restore <taskId> --date 2026-12-14 --json
```

- プラグインの画面で消した取り込みタスクは、ノートごとごみ箱へ行くので、目印も消えます。次の取り込みでまた入ります。飛ばしたい予定は、`--dry-run` を見せた時点で外します。
- その日の一覧にある目印つきのタスクで、その日の予定に ID が無い物は、予定が消えたか動いたかです。人に見せます。tco も AI も、自動では消しません。
- `warnings` に同じ目印のタスクが 2 つ以上あると出たら（2 台の端末で取り込んで同期で合わさった時など）、どれを残すかを人に聞きます。tco は最初の 1 つ（パスの順）を返し、どれも書き換えません。

## 5. 実績を予定に書き戻す（任意）

やった時間を予定に書き戻すのは任意です。書くのは AI がコネクタで行います。tco は実績を読むだけです。

```sh
tco log 2026-12-14 --json
```

## 6. 守ること

- 予定を読むのも書き戻すのも、AI のコネクタです。tco はネットに出ません。
- 取り込みの前の `--dry-run` は省きません。本人の Vault で試し打ちもしません（`tco skills get tco` の 3 節）。
- `TCO_READONLY=1` の時、新しく作る取り込みは何も書かずに exit 1（`code: "readonly"`）で止まり、既にある物は exit 0 で `alreadyExists: true` を返します。
