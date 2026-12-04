<p align="center"><img src="icon.svg" width="88" alt="WhatIfPlan icon"></p>

<h1 align="center">WhatIfPlan</h1>

<p align="center"><b>Walk it through first.</b> The trade-offs of every choice, a plan for every outcome.</p>

<p align="center">
  <a href="https://whatifplan.23daily.ai"><b>Try it → whatifplan.23daily.ai</b></a><br>
  English · <a href="README.ja.md">日本語</a> · <a href="README.zh-TW.md">繁體中文</a>
</p>

<p align="center"><img src="docs/demo-en.gif" width="860" alt="Demo: asking “Should I change jobs?”"></p>

Write down a decision you're torn about. AI grows the actions you could take, where each one might lead and how you'd respond if it happens, then recommends one. Every outcome can branch into a new question.

## Features

- **Decision tree on a canvas**: questions → actions → outcomes (good / neutral / bad, likely / possible / unlikely). Every action gets an expected value.
- **AI at every step**: suggest actions, play out their outcomes, think up counter-moves for an outcome, and recommend the best action with concrete tips.
- **One or two levels**: let AI only suggest actions, or also play out each action's outcomes and recommend one.
- **Keep only this path**: drop every sibling branch on the way to a card (Ctrl+Z to undo).
- **Your own input**: add actions, outcomes and advice by hand; the AI takes them into account.
- **No build step, no dependencies**: one Python file serves everything using only the standard library.

## Run it yourself

Requires Python 3.9+.

```bash
cp .env.example .env      # fill in the settings below
python3 server.py         # → http://localhost:5178/
```

| Variable | Required | What it does |
|---|---|---|
| `OPENAI_API_KEY` | for real AI | Without it the app uses built-in demo data. The key never leaves the server. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | for sign-in | Users sign in with Google before using AI (unless `ALLOW_ANONYMOUS` is on). |
| `OPENAI_MODEL` | no | Default `gpt-5-mini`. |
| `OPENAI_REASONING_EFFORT` | no | `minimal` / `low` / `medium` / `high` for reasoning models. |
| `OPENAI_BASE_URL` | no | Any OpenAI-compatible endpoint. |
| `AI_DAILY_LIMIT` | no | AI requests per user per day. Default `100`, `0` = unlimited. |
| `ALLOW_ANONYMOUS` | no | `true` lets people use the AI without signing in. Google sign-in still works but is optional. |
| `ANON_DAILY_LIMIT`, `ANON_TOTAL_DAILY_LIMIT` | no | With `ALLOW_ANONYMOUS`: AI requests per IP per day (default `30`) and for all guests together (default `1000`). `0` = unlimited. |
| `PUBLIC_BASE_URL` | in production | e.g. `https://whatif.example.com` |
| `SESSION_SECRET` | no | Signs the session cookie. Generated into `.session-secret` if unset. |
| `DECISION_DEV_AUTH` | no | `true` lets you skip Google with a local test account. Direct localhost connections only; always off when `PUBLIC_BASE_URL` is https. |
| `GOOGLE_ADS_ID`, `GOOGLE_ADS_SIGNUP_LABEL` | no | Optional Google Ads tag. Nothing is loaded when unset. |

**Google sign-in:** in Google Cloud Console → APIs & Services → Credentials, create an OAuth client ID (Web application) and add the redirect URI `http://localhost:5178/api/auth/google/callback` (in production: `https://<your domain>/api/auth/google/callback`).

**Deploying:** run `python3 server.py` behind a reverse proxy that terminates TLS (nginx, Caddy…) and set `PUBLIC_BASE_URL`. The server listens on `127.0.0.1` only (`PORT`, default 5178).

**User stats** are kept in SQLite (`.users.db`, or `USERS_DB`):

```bash
python3 users.py            # totals, new and active users, last 14 days
python3 users.py --list     # every user with email: keep it private
```

## Project layout

| File | |
|---|---|
| `server.py` | HTTP server: static files, `/api/ai` → OpenAI, sign-in routes |
| `auth.py` | Google OAuth (PKCE, state, nonce) and signed session cookies |
| `users.py` | User stats in SQLite, with a small CLI |
| `index.html` | The whole front end: canvas, cards, side panel |
| `shared/core.js` | Tree model, demo data and the AI prompts |
| `shared/i18n.js` | English, Japanese and Traditional Chinese strings |
| `docs/` | Demo animations |

## License

[MIT](LICENSE) · © 2026 [23daily.ai](https://23daily.ai).
