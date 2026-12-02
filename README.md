# MDev Markdown Editor

複数ファイルの同時タブ編集と左右分割リアルタイムプレビューを備えた、日本語・数式（KaTeX）・表・シンタックスハイライト対応のネイティブ Windows マークダウンエディタです。Windows 10/11 に標準搭載の WebView2 ランタイムを利用するため、追加の SDK やランタイムのインストールは通常不要で、オフライン環境でもそのまま動作します。

## すぐ使う方法（単一 `.exe` ファイル完結）

ビルド済みの実行ファイルは **`MDev.exe` 1ファイルのみ**です（外部 `.dll` ファイルや `assets` フォルダの同梱は不要です）：

- **ダウンロード**: [Releases](https://github.com/gtms-code/mdev/releases/latest) ページの「Assets」から `MDev.exe`（約 1.8 MB）をダウンロードしてください。
  - デスクトップや任意のフォルダへ **`MDev.exe` 単体だけ**をコピー・移動してもそのまま動作します。
  - 動作には Microsoft Edge WebView2 ランタイムが必要です（Windows 10/11 には通常インストール済み）。
- コマンドラインから複数のファイルを同時にタブで開くことも可能です：
  ```powershell
  .\MDev.exe path\to\doc1.md path\to\doc2.md
  ```
- エクスプローラーから複数の `.md` / `.txt` ファイルをまとめて画面へドラッグ＆ドロップすると、一気に別々のタブで開けます。

## 主な機能

- **複数ファイルのマルチタブ編集**:
  - 画面上部のタブバーで複数のファイルを同時に開いてワンクリックで切替可能。
  - タブごとに**編集テキスト・Undo/Redo履歴・カーソル位置・スクロール位置・文字コード・改行コード**を個別に保持。
  - タブのドラッグによる並び替え、ホイールによる横スクロール、中クリックでのタブ閉じ、右クリックメニュー（他のタブをすべて閉じる／保存済みタブを閉じる／ファイルパスをコピー）に対応。
  - すでに開いているファイルを再度開いた場合は、重複せず既存タブへ自動で切り替わります。
- **左右分割リアルタイム編集**: 左ペインに折り返し対応の行番号付きエディタ、右ペインにリアルタイム Markdown ビューアーを配置。中央の境界線をドラッグして幅を調整可能（ダブルクリックで 50:50 にリセット）。
- **数式（LaTeX / KaTeX）・表・コードハイライト対応**: インライン数式（`$...$`, `\(...\)`）、ブロック数式（`$$...$$`, `\[...\]`, ```` ```math ````）、GFM テーブル、主要言語のシンタックスハイライト（コピー機能付き）、タスクリストに完全オフラインで対応。
- **日本語文字コード・改行コードの自動判別と指定**:
  - 対応文字コード: **UTF-8** / **UTF-8 (BOM)** / **UTF-16 LE** / **UTF-16 BE** / **Shift-JIS (CP932)** / **EUC-JP (CP51932)**
  - Shift-JIS / EUC-JP 保存時の変換不可文字（絵文字等）の事前警告、バイナリ（NUL文字）誤読込保護、外部プログラムによるファイル変更の保存前検知に対応。
  - 対応改行コード: **CRLF** (Windows) / **LF** (Unix・macOS) / **CR**
- **文字数・行数・カーソル位置のリアルタイム表示**:
  - 行数、文字数（全体／空白・改行除く）、範囲選択時の選択文字数・選択行数をステータスバーに表示。

## ショートカットキー

| 操作 | ショートカット |
| :--- | :--- |
| メニューバーを開く | `Alt + F`（ファイル） / `Alt + E`（編集） / `Alt + I`（挿入） / `Alt + V`（表示） |
| 元に戻す / やり直し | `Ctrl + Z` / `Ctrl + Y` |
| 切り取り / コピー / 貼り付け / すべて選択 | `Ctrl + X` / `Ctrl + C` / `Ctrl + V` / `Ctrl + A` |
| 検索 / 次を検索 / 前を検索 | `Ctrl + F` / `F3` / `Shift + F3` |
| 置換 | `Ctrl + H` |
| 指定行へ移動 | `Ctrl + G` |
| 日付と時刻の挿入 | `F5` |
| 新しいタブを作成 | `Ctrl + T` / `Ctrl + N` |
| 現在のタブを閉じる | `Ctrl + W` / タブ中クリック |
| 次 / 前のタブへ切り替え | `Ctrl + Tab` / `Ctrl + Shift + Tab`（`Ctrl + PageDown` / `PageUp`） |
| ファイルを開く（複数選択可） | `Ctrl + O` |
| 上書き保存 / 名前を付けて保存 | `Ctrl + S` / `Ctrl + Shift + S` |
| 印刷 / PDF 出力 | `Ctrl + P` |
| 太字 / 斜体 / リンク挿入 | `Ctrl + B` / `Ctrl + I` / `Ctrl + K` |
| インデント / 逆インデント | `Tab` / `Shift + Tab` |

## 再ビルド・テスト方法

```powershell
# アプリのビルド（dist\MDev.exe を出力）
powershell -NoProfile -ExecutionPolicy Bypass -File .\build.ps1

# 自動テスト（文字コード・改行コード・複数タブWebView2描画検証）の実行
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\run-tests.ps1
```

## ライセンス

MDev は [MIT License](LICENSE) で公開しています。

同梱している以下のライブラリは、それぞれのライセンスに従います。

| ライブラリ | ライセンス |
| :--- | :--- |
| [markdown-it](https://github.com/markdown-it/markdown-it) 14.1.0 | MIT |
| [KaTeX](https://github.com/KaTeX/KaTeX) 0.16.11 | MIT |
| [highlight.js](https://github.com/highlightjs/highlight.js) 11.9.0 | BSD-3-Clause |
| [Microsoft Edge WebView2 SDK](https://www.nuget.org/packages/Microsoft.Web.WebView2) 1.0.2792.45（`lib` 内の DLL） | Microsoft のライセンス条項 |
