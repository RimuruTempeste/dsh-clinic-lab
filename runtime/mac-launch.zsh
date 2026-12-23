#!/bin/zsh
set -eu
cd "${0:A:h:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
case "$(/usr/bin/uname -m)" in
  arm64) arch=arm64 ;;
  x86_64) arch=x64 ;;
  *) echo '此版本支持 Apple 芯片和 Intel Mac。'; exit 1 ;;
esac
bin="$PWD/mac-runtime/electron-$arch/Electron.app/Contents/MacOS/Electron"
unset ELECTRON_RUN_AS_NODE
if [[ ! -x "$bin" ]]; then
  if [[ -d mac-runtime ]]; then
    echo "缺少可执行运行库，请重新完整解压 macOS 版。"
    exit 1
  fi
  if ! command -v node >/dev/null; then
    echo "源码版需要 Node.js 24。也可以从 GitHub Releases 下载完整的 macOS 版。"
    exit 1
  fi
  if [[ "$1" = voice ]]; then exec node runtime/setup.cjs; fi
  exec node runtime/start.cjs
fi
if [[ "$1" = voice ]]; then
  echo '将下载并校验约 268 MB 的模型，已有的完整文件会跳过。'
  ELECTRON_RUN_AS_NODE=1 "$bin" "$PWD/runtime/setup.cjs"
  echo '请重新打开门诊听记。'
  exit 0
fi
exec "$bin" "$PWD/plugin/desktop.cjs"
