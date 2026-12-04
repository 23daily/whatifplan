<p align="center"><img src="icon.svg" width="88" alt="WhatIfPlan アイコン"></p>

<h1 align="center">WhatIfPlan</h1>

<p align="center"><b>まず一度、歩いてみる。</b>選択ごとの良し悪しと、結果ごとの対策を。</p>

<p align="center">
  <a href="https://whatifplan.23daily.ai/?lang=ja"><b>今すぐ試す → whatifplan.23daily.ai</b></a><br>
  <a href="README.md">English</a> · 日本語 · <a href="README.zh-TW.md">繁體中文</a>
</p>

<p align="center"><img src="docs/demo-ja.gif" width="860" alt="デモ：「転職すべき？」と聞いてみる"></p>

迷っていることを書いてみてください。AI が取れる行動、それぞれの結果、そうなったときの対応を枝分かれさせ、おすすめを提案します。どの結果からも、新しい分かれ道を伸ばせます。

## 機能

- **キャンバス上の意思決定ツリー**：問い → 行動 → 結果（良い／ふつう／悪い、起こりやすさ）。行動ごとに期待値を計算します。
- **どの段階でも AI に頼める**：行動の提案、結果の予測、結果に対する対策、具体的なアドバイス付きのおすすめ。
- **AI の深さ 1 段／2 段**：行動だけ考えるか、各行動の結果まで予測しておすすめするかを選べます。
- **このルートだけ残す**：あるカードまでの道筋以外の枝をまとめて削除（Ctrl+Z で元に戻す）。
- **自分の考えも入れられる**：行動・結果・アドバイスを手で追加すると、AI もそれを踏まえます。
- **ビルド不要・依存パッケージなし**：Python 標準ライブラリだけで動く 1 ファイルのサーバーです。

## 自分で動かす

Python 3.9 以上が必要です。

```bash
cp .env.example .env      # 下の設定を記入
python3 server.py         # → http://localhost:5178/
```

| 変数 | 必須 | 内容 |
|---|---|---|
| `OPENAI_API_KEY` | 本物の AI を使うなら | ない場合は内蔵のデモデータで動きます。キーはサーバーの外に出ません。 |
| `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET` | ログインに必要 | AI を使う前に Google でログインします（`ALLOW_ANONYMOUS` のときは任意）。 |
| `OPENAI_MODEL` | いいえ | 既定は `gpt-5-mini`。 |
| `OPENAI_REASONING_EFFORT` | いいえ | 推論モデル用：`minimal` / `low` / `medium` / `high`。 |
| `OPENAI_BASE_URL` | いいえ | OpenAI 互換の任意のエンドポイント。 |
| `AI_DAILY_LIMIT` | いいえ | 1 人 1 日あたりの AI 呼び出し回数。既定 `100`、`0` で無制限。 |
| `ALLOW_ANONYMOUS` | いいえ | `true` でログインせずに AI を使えます。Google ログインも使えますが必須ではありません。 |
| `ANON_DAILY_LIMIT`、`ANON_TOTAL_DAILY_LIMIT` | いいえ | `ALLOW_ANONYMOUS` のとき：IP ごとの 1 日の AI 回数（既定 `30`）と、ゲスト全体の 1 日の上限（既定 `1000`）。`0` で無制限。 |
| `PUBLIC_BASE_URL` | 本番環境で | 例：`https://whatif.example.com` |
| `SESSION_SECRET` | いいえ | セッション Cookie の署名鍵。未設定なら `.session-secret` に自動生成。 |
| `DECISION_DEV_AUTH` | いいえ | `true` で Google を使わずローカルのテストアカウントでログイン。localhost への直接接続のみ、`PUBLIC_BASE_URL` が https のときは常に無効。 |
| `GOOGLE_ADS_ID`、`GOOGLE_ADS_SIGNUP_LABEL` | いいえ | 任意の Google 広告タグ。未設定なら何も読み込みません。 |

**Google ログイン**：Google Cloud Console → API とサービス → 認証情報 で「OAuth クライアント ID」（ウェブ アプリケーション）を作成し、リダイレクト URI に `http://localhost:5178/api/auth/google/callback` を追加します（本番：`https://<ドメイン>/api/auth/google/callback`）。

**デプロイ**：TLS を終端するリバースプロキシ（nginx、Caddy など）の後ろで `python3 server.py` を動かし、`PUBLIC_BASE_URL` を設定します。サーバーは `127.0.0.1` だけで待ち受けます（`PORT`、既定 5178）。

**ユーザー統計**は SQLite（`.users.db` または `USERS_DB`）に保存されます：

```bash
python3 users.py            # 総数、新規・アクティブユーザー、直近 14 日
python3 users.py --list     # メールアドレス付きの全ユーザー（公開しないこと）
```

## ファイル構成

| ファイル | |
|---|---|
| `server.py` | HTTP サーバー：静的ファイル、`/api/ai` → OpenAI、ログイン |
| `auth.py` | Google OAuth（PKCE・state・nonce）と署名付きセッション Cookie |
| `users.py` | SQLite のユーザー統計と CLI |
| `index.html` | フロントエンド一式：キャンバス、カード、サイドパネル |
| `shared/core.js` | ツリーのモデル、デモデータ、AI のプロンプト |
| `shared/i18n.js` | 英語・日本語・繁体字中国語の文言 |
| `docs/` | デモアニメーション |

## ライセンス

[MIT](LICENSE) · © 2026 [23daily.ai](https://23daily.ai).
