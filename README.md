# 採点集計システム (Judging Tabulation System)

社交ダンス競技会の審査員採点を、インターネットに接続しない無線LAN内で集計するシステムです。
スケーティングシステム(予選=チェック法、決勝=順位法)に基づき、ヒート表の作成、審査員端末での入力、
通過者・順位の集計、結果の印刷・Excel出力までを行います。

## 特徴
- 依存パッケージなし(Node.js のみ)。中央PCで `node server.js` を起動
- 審査員端末はブラウザで `judge.html` を開く(運営画面にQRコードを表示)
- 運営画面 `admin.html`、結果の印刷・掲示 `print.html`
- 欠場・棄権、種目別の分岐、総合成績、Excel/CSV 出場者取り込みに対応

## 使い方(概要)
1. Node.js をインストール(Windows 用の起動セットを使う場合は不要)
2. このフォルダで `node server.js`
3. 中央PCのブラウザで `http://localhost:8080/admin.html` を開く
4. 審査員端末で、運営画面に表示された URL(または QR)を開く

出場者一覧のひな形: `Entry_Template_Seed.xlsx`

## 試験
`npm install jsdom jsqr` のあと、`node test_*.js` を実行します(`test_pdf.js` は旧式のため除外)。

## ライセンス
GNU Affero General Public License v3.0 or later (AGPL-3.0-or-later)。全文は [LICENSE](LICENSE)。
第三者ソフトウェアは [NOTICE](NOTICE) を参照してください。

ネットワーク越しに利用者へ提供する場合(例: 大会で本システムを改変して使う場合)も、
利用者にその改変版のソースコードを提供する必要があります(AGPL 第13条)。
画面下部の「ソースコード」リンクは、その入手先を示すためのものです。

Copyright (C) 2026 Tatsushi Miyake (三宅建史)
本ソフトウェアは、三宅建史が AI(Claude, Anthropic)の支援を受けて開発しました。

---

# English summary
A judging-tabulation system for ballroom/latin dance competitions (Skating System), designed to run on
an offline local network. No npm dependencies: run `node server.js` and open `admin.html`.
Licensed under AGPL-3.0-or-later. See LICENSE and NOTICE.
