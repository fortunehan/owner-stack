#!/bin/sh
# 用法：wait-agents.sh <agent id>...
# 在后台运行。对每个 agent 同时跑 `paseo wait <id> --json`，读 JSON 的 status，不解析文字表格。
# 任一 agent 出结果就打印一行并退出：
#   ASK  <id> <请求 id>  这个 agent 有没报过的提问或权限请求（paseo wait 的 status 为 permission）
#   DONE <id> idle       这个 agent 停下了
#   ERR  <id> <原因>     agent 以错误结束或等待失败，例如 Paseo 没在运行、agent 不存在、连续读不到 permit ls
# 每个提问只报一次：用 `paseo send` 答复后，提问条目仍留在 `permit ls` 里，paseo wait 会一直报 permission；
# 报过的请求 id 记在 $SEEN（只记真正打印出来的那一个），全都报过时隔 60 秒再等，直到 agent 停下或冒出新的提问。
# 需要 python3 解析 JSON。
P=$(command -v paseo || echo /Applications/Paseo.app/Contents/Resources/bin/paseo)
[ -x "$P" ] || { echo "找不到 paseo 命令行：把它加进 PATH 后重试" >&2; exit 2; }
command -v python3 > /dev/null || { echo "需要 python3 解析 JSON" >&2; exit 2; }
[ $# -gt 0 ] || { echo "usage: $0 <agent id>..." >&2; exit 2; }
SEEN=${TMPDIR:-/tmp}/paseo-owner-asks-seen
touch "$SEEN" || { echo "写不了 $SEEN" >&2; exit 2; }
OUT=$(mktemp "${TMPDIR:-/tmp}/paseo-owner-wait.XXXXXX") || { echo "建不了临时文件" >&2; exit 2; }

# json_of status | json_of message | json_of error | json_of <agent id> <seen 文件>
# 输出前面可能有 Electron 打到 stderr 的一行日志，所以从第一个能解析的 JSON 行读起。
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
if mode in ("status", "message"):
    print(data.get(mode, "") if isinstance(data, dict) else "")
elif mode == "error":
    err = data.get("error") if isinstance(data, dict) else None
    print((err.get("message") or err.get("code") or "") if isinstance(err, dict) else "")
elif not isinstance(data, list):
    print("!")
else:
    seen = set(open(sys.argv[2]).read().split())
    for item in data:
        if item.get("agentId", "").startswith(mode) and item.get("id") and item["id"] not in seen:
            print(item["id"])
            break
' "$@"
}

watch() {
  id=$1
  fails=0
  while :; do
    res=$("$P" wait "$id" --json --timeout 3600 2>&1)
    status=$(printf '%s' "$res" | json_of status)
    case "$status" in
      timeout) continue ;;
      idle) echo "DONE $id idle" >> "$OUT"; return ;;
      error)
        reason=$(printf '%s' "$res" | json_of message)
        echo "ERR $id ${reason:-agent 以错误结束}" >> "$OUT"
        return ;;
      permission)
        req=$("$P" permit ls --json 2>&1 | json_of "$id" "$SEEN")
        if [ "$req" = "!" ]; then
          fails=$((fails+1))
          if [ "$fails" -ge 3 ]; then echo "ERR $id 连续三次读不到 permit ls 的结果" >> "$OUT"; return; fi
          sleep 20
          continue
        fi
        fails=0
        if [ -n "$req" ]; then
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
trap 'kill $(for p in $pids; do tree "$p"; done) 2>/dev/null; rm -f "$OUT"' EXIT
trap 'exit 130' INT TERM
for id in "$@"; do
  watch "$id" &
  pids="$pids $!"
done
while [ ! -s "$OUT" ]; do
  alive=0
  for p in $pids; do kill -0 "$p" 2>/dev/null && alive=1; done
  if [ "$alive" = 0 ] && [ ! -s "$OUT" ]; then echo "ERR - 所有等待进程都退出了，但没有写出结果"; exit 3; fi
  sleep 2
done
first=$(head -1 "$OUT")
echo "$first"
case "$first" in
  ASK*) echo "$first" | awk '{print $3}' >> "$SEEN"; sed -n 2p "$OUT" ;;
  ERR*) exit 3 ;;
esac
exit 0
