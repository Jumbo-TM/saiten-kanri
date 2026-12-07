#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Tatsushi Miyake (三宅建史)
# This program is free software under the GNU AGPL v3 or later. No warranty.
# Source code and license: https://github.com/Jumbo-TM/saiten-kanri
# 採点システム 起動ファイル (Mac)  ダブルクリックでサーバーを起動し、運営画面をブラウザで開きます。
# このファイルは server.js と同じフォルダに置いてください。(デスクトップにはエイリアスを置く)
cd "$(dirname "$0")" || exit 1

# ダブルクリック起動では nvm / Homebrew の node に PATH が通っていないことがあるので、探して補う
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  [ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1
fi

if [ ! -f server.js ]; then
  echo "【エラー】server.js が見つかりません。"
  echo "この起動ファイルを、server.js と同じフォルダに置いてください。"
  echo; read -r -p "Enter キーでこの窓を閉じます..." _
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "【エラー】Node.js が見つかりません。"
  echo "Node.js をインストールしてから、もう一度起動してください。(https://nodejs.org)"
  echo; read -r -p "Enter キーでこの窓を閉じます..." _
  exit 1
fi

node server.js
status=$?

echo
echo "このウィンドウではサーバーは動いていません。(終了コード: $status)"
read -r -p "Enter キーでこの窓を閉じます..." _
