#!/bin/sh
# Claude がファイルを編集したら、そのファイルだけ eslint --fix で整える。失敗しても作業は止めない。
f=$(node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).tool_input?.file_path??"")}catch{}})')
case "$f" in
  *.ts|*.tsx|*.js|*.mjs) (cd "$CLAUDE_PROJECT_DIR" && node node_modules/eslint/bin/eslint.js --fix --no-warn-ignored "$f") >/dev/null 2>&1 ;;
esac
exit 0
