#!/bin/sh
# 用法：wait-agents.sh <agent id>...
# 在后台运行。对每个 agent 同时跑 `paseo wait <id> --json`，读 JSON 的 status，不解析文字表格。
# 任一 agent 出结果就打印一行并退出：
#   ASK  <id> <请求 id>  这个 agent 有没报过的提问或权限请求（paseo wait 的 status 为 permission）
#   DONE <id> <status>   这个 agent 停下了：idle 或 error
#   ERR  <id> <原因>     等待失败，例如 Paseo 没在运行、agent 不存在
# 每个提问只报一次：用 `paseo send` 答复后，提问条目仍留在 `permit ls` 里，paseo wait 会一直报 permission；
# 报过的请求 id 记在 $SEEN，全都报过时隔 60 秒再等，直到 agent 停下或冒出新的提问。
P=$(command -v paseo || echo /Applications/Paseo.app/Contents/Resources/bin/paseo)
[ -x "$P" ] || { echo "找不到 paseo 命令行：把它加进 PATH 后重试" >&2; exit 2; }
command -v python3 > /dev/null || { echo "需要 python3 解析 JSON" >&2; exit 2; }
[ $# -gt 0 ] || { echo "usage: $0 <agent id>..." >&2; exit 2; }
SEEN=${TMPDIR:-/tmp}/paseo-owner-asks-seen
touch "$SEEN"
OUT=$(mktemp "${TMPDIR:-/tmp}/paseo-owner-wait.XXXXXX")

json_of() {
  python3 -c '
import json, sys
text = sys.stdin.read()
data = None
for line_start in [0] + [i + 1 for i, c in enumerate(text) if c == "\n"]:
    if text[line_start:line_start + 1] in ("{", "["):
        try:
            data = json.JSONDecoder().raw_decode(text, line_start)[0]
            break
        except ValueError:
            pass
mode = sys.argv[1]
if mode == "status":
    print(data.get("status", "") if isinstance(data, dict) else "")
elif mode == "error":
    err = data.get("error") if isinstance(data, dict) else None
    print((err or {}).get("message") or (err or {}).get("code") or "" if isinstance(err, dict) else "")
else:
    seen = set(open(sys.argv[2]).read().split())
    for item in data if isinstance(data, list) else []:
        if item.get("agentId", "").startswith(mode) and item.get("id") and item["id"] not in seen:
            print(item["id"])
            break
' "$@"
}

watch() {
  id=$1
  while :; do
    res=$("$P" wait "$id" --json --timeout 3600 2>&1)
    status=$(printf '%s' "$res" | json_of status)
    case "$status" in
      timeout) continue ;;
      idle|error) echo "DONE $id $status" >> "$OUT"; return ;;
      permission)
        req=$("$P" permit ls --json 2>&1 | json_of "$id" "$SEEN")
        if [ -n "$req" ]; then
          echo "$req" >> "$SEEN"
          printf 'ASK %s %s\n提问原文：%s logs %s --json | grep -A8 request_user_input\n' "$id" "$req" "$P" "$id" >> "$OUT"
          return
        fi
        sleep 60 ;;
      *)
        reason=$(printf '%s' "$res" | json_of error)
        echo "ERR $id ${reason:-paseo wait 没有返回可读的结果}" >> "$OUT"
        return ;;
    esac
  done
}

tree() {
  for c in $(pgrep -P "$1"); do tree "$c"; done
  echo "$1"
}

pids=""
for id in "$@"; do
  watch "$id" &
  pids="$pids $!"
done
trap 'kill $(for p in $pids; do tree "$p"; done) 2>/dev/null; rm -f "$OUT"' EXIT INT TERM
while [ ! -s "$OUT" ]; do sleep 2; done
head -2 "$OUT" | awk 'NR==1 || /^提问原文/'
case "$(head -1 "$OUT")" in ERR*) exit 3 ;; esac
exit 0
