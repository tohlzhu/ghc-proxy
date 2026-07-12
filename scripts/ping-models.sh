#!/usr/bin/env bash
#
# ping-models.sh — 依次向本地网关的各模型发送 "Ping" 探活请求。
#
# 用法:
#   export GHCP_TOKEN="ghcp_xxx"        # 也可在运行前 export，或用下面的默认值
#   ./ping-models.sh                    # 探测所有模型
#   ./ping-models.sh gpt-5.5 claude-opus-4.8   # 只探测指定模型
#
# 环境变量:
#   GHCP_TOKEN  鉴权 token（必填）
#   BASE_URL    网关地址，默认 http://localhost:8080

set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:8080}"
TOKEN="${GHCP_TOKEN:-}"

if [[ -z "$TOKEN" ]]; then
  echo "错误: 请先设置环境变量 GHCP_TOKEN，例如:" >&2
  echo '  export GHCP_TOKEN="ghcp_xxx"' >&2
  exit 1
fi

# 是否有 jq 用于美化输出
if command -v jq >/dev/null 2>&1; then
  HAVE_JQ=1
else
  HAVE_JQ=0
  echo "提示: 未检测到 jq，将输出原始 JSON。安装后可自动美化。" >&2
fi

# 模型清单: "模型名|接口类型"
# 接口类型: responses | chat | messages
MODELS=(
  "gpt-5.6-luna|responses"
  "gpt-5.6-sol|responses"
  "gpt-5.6-terra|responses"
  "gpt-5.5|responses"
  "gpt-5.4|responses"
  "claude-sonnet-5|messages"
  "claude-sonnet-4.6|messages"
  "claude-opus-4.8|messages"
  "gemini-3.5-flash|chat"
)

# 美化 JSON（jq 可用则美化，否则原样输出；非法 JSON 也原样输出）
pretty() {
  if [[ "$HAVE_JQ" == "1" ]]; then
    jq . 2>/dev/null || cat
  else
    cat
  fi
}

# ping_model <model> <api_type>
# 通过 -w 追加 "\n<http_code> <time_total>" 到响应末尾，再拆分出状态行与 body。
ping_model() {
  local model="$1"
  local api="$2"
  local url auth body raw status_line http_code time_total resp_body

  case "$api" in
    responses)
      url="$BASE_URL/v1/responses"
      auth="Authorization: Bearer ${TOKEN}"
      body="{\"model\":\"$model\",\"input\":\"Ping\"}"
      ;;
    chat)
      url="$BASE_URL/v1/chat/completions"
      auth="Authorization: Bearer ${TOKEN}"
      body="{\"model\":\"$model\",\"messages\":[{\"role\":\"user\",\"content\":\"Ping\"}]}"
      ;;
    messages)
      url="$BASE_URL/v1/messages"
      auth="x-api-key: $TOKEN"
      body="{\"model\":\"$model\",\"max_tokens\":500,\"messages\":[{\"role\":\"user\",\"content\":\"Ping\"}]}"
      ;;
    *)
      echo "未知接口类型: $api" >&2
      return 1
      ;;
  esac

  # -w 把状态码和总耗时追加到输出末尾（单独一行）
  if ! raw="$(curl -sS -w $'\n%{http_code} %{time_total}' "$url" \
    -H "$auth" \
    -H 'content-type: application/json' \
    -d "$body")"; then
    return 1
  fi

  status_line="${raw##*$'\n'}"   # 最后一行: "<code> <seconds>"
  resp_body="${raw%$'\n'*}"      # 其余部分: 响应体
  http_code="${status_line%% *}"
  time_total="${status_line##* }"

  printf 'HTTP %s | %ss\n' "$http_code" "$time_total"
  printf '%s\n' "$resp_body" | pretty
}

# 若传入参数，则只探测这些模型
declare -a targets=()
if [[ $# -gt 0 ]]; then
  for want in "$@"; do
    for entry in "${MODELS[@]}"; do
      if [[ "${entry%%|*}" == "$want" ]]; then
        targets+=("$entry")
      fi
    done
  done
  if [[ ${#targets[@]} -eq 0 ]]; then
    echo "没有匹配的模型: $*" >&2
    exit 1
  fi
else
  targets=("${MODELS[@]}")
fi

for entry in "${targets[@]}"; do
  model="${entry%%|*}"
  api="${entry##*|}"
  echo "==================================================="
  echo ">> $model  ($api)"
  echo "---------------------------------------------------"
  if ! ping_model "$model" "$api"; then
    echo "[请求失败] $model" >&2
  fi
  echo
done
