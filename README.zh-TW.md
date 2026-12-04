<p align="center"><img src="icon.svg" width="88" alt="WhatIfPlan 圖示"></p>

<h1 align="center">WhatIfPlan</h1>

<p align="center"><b>先走一遍。</b>每個選擇的好壞，每種結果的對策。</p>

<p align="center">
  <a href="https://whatifplan.23daily.ai/?lang=zh-Hant"><b>立即試用 → whatifplan.23daily.ai</b></a><br>
  <a href="README.md">English</a> · <a href="README.ja.md">日本語</a> · 繁體中文
</p>

<p align="center"><img src="docs/demo-zh-TW.gif" width="860" alt="示範：問「我是否該換工作？」"></p>

寫下一件你在猶豫的事。AI 會幫你長出可以採取的行動、每個行動可能的結果、結果發生時怎麼對應，再給出推薦。任何一個結果都能繼續長出新的分岔。

## 功能

- **畫布上的決策樹**：問題 → 行動 → 結果（好／普通／壞、很可能／有可能／不太可能），每個行動算出期望值。
- **每一步都能請 AI**：想行動、推演結果、針對結果思考對策、推薦最好的行動並附上具體建議。
- **AI 思考一層或兩層**：只想行動，或連每個行動的結果一起推演並推薦。
- **只保留這條路線**：一次移除到某張卡片為止沿路的其他分支（Ctrl+Z 可復原）。
- **加入自己的想法**：可以手動加行動、結果和建議，AI 會一起考慮。
- **不用建置、沒有相依套件**：一個 Python 檔，只用標準函式庫就能跑。

## 自己架設

需要 Python 3.9 以上。

```bash
cp .env.example .env      # 填入下面的設定
python3 server.py         # → http://localhost:5178/
```

| 變數 | 必填 | 說明 |
|---|---|---|
| `OPENAI_API_KEY` | 要用真的 AI 時 | 沒有的話會用內建的示範資料。key 只留在伺服器，不會送到瀏覽器。 |
| `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET` | 登入需要 | 使用 AI 前要先用 Google 登入（開了 `ALLOW_ANONYMOUS` 就不強制）。 |
| `OPENAI_MODEL` | 否 | 預設 `gpt-5-mini`。 |
| `OPENAI_REASONING_EFFORT` | 否 | 推理模型可設 `minimal` / `low` / `medium` / `high`。 |
| `OPENAI_BASE_URL` | 否 | 任何相容 OpenAI 格式的端點。 |
| `AI_DAILY_LIMIT` | 否 | 每人每天最多呼叫幾次 AI，預設 `100`，`0` 表示不限。 |
| `ALLOW_ANONYMOUS` | 否 | 設成 `true` 時不用登入也能用 AI；Google 登入仍可用，但不強制。 |
| `ANON_DAILY_LIMIT`、`ANON_TOTAL_DAILY_LIMIT` | 否 | 開了 `ALLOW_ANONYMOUS` 時：每個 IP 每天的 AI 次數（預設 `30`），以及所有未登入訪客加起來的每日上限（預設 `1000`）。`0` 表示不限。 |
| `PUBLIC_BASE_URL` | 正式環境需要 | 例如 `https://whatif.example.com` |
| `SESSION_SECRET` | 否 | 簽 session cookie 的金鑰，沒設定會自動產生並存在 `.session-secret`。 |
| `DECISION_DEV_AUTH` | 否 | `true` 時本機可跳過 Google、用測試帳號登入。只接受直接連到本機的請求；`PUBLIC_BASE_URL` 是 https 時一律停用。 |
| `GOOGLE_ADS_ID`、`GOOGLE_ADS_SIGNUP_LABEL` | 否 | 選填的 Google Ads 代碼，沒設定就不載入任何追蹤碼。 |

**Google 登入**：到 Google Cloud Console → API 和服務 → 憑證，建立「OAuth 用戶端 ID」（網頁應用程式），已授權的重新導向 URI 加上 `http://localhost:5178/api/auth/google/callback`（正式環境改成 `https://<你的網域>/api/auth/google/callback`）。

**部署**：把 `python3 server.py` 放在負責 HTTPS 的反向代理（nginx、Caddy 等）後面，並設定 `PUBLIC_BASE_URL`。伺服器只在 `127.0.0.1` 上監聽（`PORT`，預設 5178）。

**使用者統計**存在 SQLite（`.users.db` 或 `USERS_DB`）：

```bash
python3 users.py            # 總人數、新使用者、活躍人數、最近 14 天
python3 users.py --list     # 列出每個使用者和 email，請勿公開
```

## 檔案結構

| 檔案 | |
|---|---|
| `server.py` | HTTP 伺服器：靜態檔、`/api/ai` 轉送 OpenAI、登入 |
| `auth.py` | Google OAuth（PKCE、state、nonce）與簽章的 session cookie |
| `users.py` | SQLite 使用者統計與指令工具 |
| `index.html` | 整個前端：畫布、卡片、右側面板 |
| `shared/core.js` | 決策樹資料模型、示範資料、AI 提示詞 |
| `shared/i18n.js` | 英文、日文、繁體中文字串 |
| `docs/` | 示範動畫 |

## 授權

[MIT](LICENSE) · © 2026 [23daily.ai](https://23daily.ai).
