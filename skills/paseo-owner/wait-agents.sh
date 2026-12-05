#!/bin/sh
# 用法：wait-agents.sh <agent id>...
# 短 id 或 `paseo run -q` 打印的完整 UUID 都可以，统一截成 7 位短 id 再比对。
# 在后台运行。每 60 秒查一次，遇到下面任一情况就打印一行并退出：
#   ASK  <id> <请求 id>  这个 agent 有待答复的提问（提问时状态可能仍是 running，只看状态发现不了）
#   DONE <id>            这个 agent 连续四次不是 running（等自己后台测试的 agent 会短暂 idle，所以要连续四次）
#   ERR                  连续四次读不到 agent 列表（Paseo 没在运行时，读不到不等于做完了）
# 每个提问只报一次：用 `paseo send` 答复后，提问条目仍留在 `permit ls` 里清不掉，
# 报过的请求 id 记在 $SEEN，重新等待时跳过。
P=$(command -v paseo || echo /Applications/Paseo.app/Contents/Resources/bin/paseo)
[ -x "$P" ] || { echo "找不到 paseo 命令行：把它加进 PATH 后重试" >&2; exit 2; }
SEEN=${TMPDIR:-/tmp}/paseo-owner-asks-seen
[ $# -gt 0 ] || { echo "usage: $0 <agent id>..." >&2; exit 2; }
ids=""
for a in "$@"; do ids="$ids $(printf %s "$a" | cut -c1-7)"; done
set -- $ids
for id in "$@"; do eval "c_$id=0"; done
touch "$SEEN"
miss=0
while :; do
  # 每行：<短 id> <请求 id>
  asks=$("$P" permit ls --json 2>/dev/null | awk -F'"' '/"id":/{r=$4} /"agentShortId":/{print $4, r}')
  out=$("$P" ls -a 2>/dev/null || "$P" ls 2>/dev/null)
  if [ -z "$out" ]; then
    miss=$((miss+1))
    if [ "$miss" -ge 4 ]; then echo "ERR 连续四次读不到 agent 列表，确认 Paseo 在运行后重跑本脚本"; exit 3; fi
    sleep 60
    continue
  fi
  miss=0
  for id in "$@"; do
    req=$(printf '%s\n' "$asks" | awk -v a="$id" '$1==a{print $2}' | grep -vxFf "$SEEN" | head -1)
    if [ -n "$req" ]; then
      echo "$req" >> "$SEEN"
      echo "ASK $id $req"
      echo "提问原文：$P logs $id --json | grep -A8 request_user_input"
      exit 0
    fi
    line=$(printf '%s\n' "$out" | grep "^$id" | head -1)
    case "$line" in
      *running*) eval "c_$id=0" ;;
      *) eval "c_$id=\$((c_$id+1))" ;;
    esac
    eval "n=\$c_$id"
    if [ "$n" -ge 4 ]; then echo "DONE $id :: $line"; exit 0; fi
  done
  sleep 60
done
