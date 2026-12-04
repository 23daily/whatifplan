#!/usr/bin/env python3
"""WhatIfPlan 伺服器：提供靜態檔案，並把 /api/ai 轉送到 OpenAI。

API key 只放在伺服器端（環境變數或專案根目錄的 .env），不會送到瀏覽器。

    OPENAI_API_KEY=sk-...          必填
    OPENAI_MODEL=gpt-5-mini        選填，預設 gpt-5-mini
    OPENAI_REASONING_EFFORT=low    選填，推理模型才需要；不支援的模型請留空
    OPENAI_BASE_URL=...            選填，相容 OpenAI 格式的其他端點
    GOOGLE_CLIENT_ID=...           Google 登入（使用 AI 前必須登入），詳見 auth.py
    GOOGLE_CLIENT_SECRET=...
    GOOGLE_ADS_ID=AW-...           選填，Google Ads 代碼（gtag.js）；沒設定就不載入
    GOOGLE_ADS_SIGNUP_LABEL=...    選填，Google 登入成功時回報的轉換標籤
    AI_DAILY_LIMIT=100             選填，每個使用者每天最多呼叫幾次 AI（0 = 不限）
    ALLOW_ANONYMOUS=true           選填，不登入也能用 AI（Google 登入仍可用，但不強制）
    ANON_DAILY_LIMIT=30            選填，未登入時每個 IP 每天最多幾次 AI（0 = 不限）
    ANON_TOTAL_DAILY_LIMIT=1000    選填，所有未登入訪客加起來每天最多幾次 AI（0 = 不限）

啟動： python3 server.py  →  http://localhost:5178/
"""
import hashlib
import hmac
import html
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("PORT", "5178"))


def load_env():
    path = os.path.join(ROOT, ".env")
    if not os.path.exists(path):
        return
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip("\"'"))


load_env()

import auth  # noqa: E402  （要在 load_env 之後，才讀得到 .env 裡的設定）
import users  # noqa: E402  使用者紀錄（.users.db），看統計：python3 users.py


def cfg():
    return {
        "key": os.environ.get("OPENAI_API_KEY", "").strip(),
        "model": os.environ.get("OPENAI_MODEL", "gpt-5-mini").strip(),
        "effort": os.environ.get("OPENAI_REASONING_EFFORT", "").strip(),
        "base": os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/"),
    }


LANGS = ("en", "ja", "zh-Hant")

# 只提供這幾個靜態檔，其他一律 404（不用黑名單：/%2eenv 這類編碼過的網址繞得過黑名單）
STATIC_FILES = ("/icon.svg", "/apple-touch-icon.png", "/shared/core.js", "/shared/i18n.js")

# /api/ai 只接受這個網站前端會送的請求形狀，避免被當成通用的 OpenAI 代理
MAX_BODY = 128 * 1024        # 位元組
MAX_PROMPT_CHARS = 60000     # 所有訊息加起來的字數
MAX_MESSAGES = 4


def env_int(name, default):
    try:
        return max(0, int(os.environ.get(name, str(default))))
    except ValueError:
        return default


def daily_limit():
    return env_int("AI_DAILY_LIMIT", 100)


def allow_anonymous():
    return os.environ.get("ALLOW_ANONYMOUS", "").strip().lower() in ("1", "true", "yes", "on")


def client_ip(handler):
    # 伺服器只聽 127.0.0.1；前面有 nginx 時真實來源在 X-Real-IP（nginx 會覆寫，訪客偽造不了）
    return (handler.headers.get("X-Real-IP") or handler.client_address[0]).strip()[:64]


def anon_user(handler):
    """未登入的訪客：用 IP 加伺服器密鑰和日期算出的雜湊當代號，不存 IP 本身，每天換一個。"""
    day = users.today()
    digest = hmac.new(auth.secret(ROOT),f"{day}|{client_ip(handler)}".encode(), hashlib.sha256).hexdigest()
    return {"sub": "anon:" + digest[:20], "email": None, "name": None}


def clean_messages(body):
    """檢查並只保留 role 和 content；格式不對就回傳 None。"""
    msgs = body.get("messages") if isinstance(body, dict) else None
    if not isinstance(msgs, list) or not 1 <= len(msgs) <= MAX_MESSAGES:
        return None
    out, total = [], 0
    for m in msgs:
        if not isinstance(m, dict) or m.get("role") not in ("system", "user") or not isinstance(m.get("content"), str):
            return None
        total += len(m["content"])
        out.append({"role": m["role"], "content": m["content"]})
    return out if total <= MAX_PROMPT_CHARS else None


def ads_cfg():
    """Google Ads 代碼。格式不對就當作沒設定，避免把任意字串塞進頁面。"""
    tag = os.environ.get("GOOGLE_ADS_ID", "").strip()
    label = os.environ.get("GOOGLE_ADS_SIGNUP_LABEL", "").strip()
    if not re.fullmatch(r"AW-\d{6,15}", tag):
        return None
    return {"id": tag, "signup": label if re.fullmatch(r"[A-Za-z0-9_-]{1,64}", label) else ""}


def ads_snippet():
    a = ads_cfg()
    if not a:
        return ""
    conf = json.dumps({"id": a["id"], "signup": a["signup"]})
    return (
        f'<script async src="https://www.googletagmanager.com/gtag/js?id={a["id"]}"></script>\n'
        f"<script>window.DT_ADS={conf};window.dataLayer=window.dataLayer||[];"
        f"function gtag(){{dataLayer.push(arguments);}}gtag('js',new Date());gtag('config',{json.dumps(a['id'])});</script>\n"
    )


def site_base(handler):
    return auth.base_url(handler)


def robots_txt(base):
    # 首頁開放給搜尋引擎；API（含登入）不收錄
    return f"User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: {base}/sitemap.xml\n"


def sitemap_xml(base):
    # 首頁的三種語言，各自列出其他語言版本
    urls = {l: html.escape(f"{base}/?lang={l}") for l in LANGS}
    alts = "".join(f'\n    <xhtml:link rel="alternate" hreflang="{l}" href="{u}"/>' for l, u in urls.items())
    alts += f'\n    <xhtml:link rel="alternate" hreflang="x-default" href="{html.escape(base + "/")}"/>'
    items = "".join(
        f"\n  <url>\n    <loc>{u}</loc>\n    <changefreq>monthly</changefreq>\n    <priority>1.0</priority>{alts}\n  </url>"
        for u in urls.values()
    )
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">'
        f"{items}\n</urlset>\n"
    )


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        # 本機開發用：每次都向伺服器確認，改完檔案重新整理就看得到，不會卡在舊版
        if not any(h.lower().startswith(b"cache-control") for h in getattr(self, "_headers_buffer", [])):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def send_json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def redirect(self, location, set_cookies=()):
        self.send_response(302)
        self.send_header("Location", location)
        for c in set_cookies:
            if c:
                self.send_header("Set-Cookie", c)
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def send_json_cookie(self, code, obj, cookie):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(body)

    def send_text(self, code, text, ctype):
        body = text.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        query = urllib.parse.parse_qs(self.path.split("?", 1)[1] if "?" in self.path else "")
        # 舊網址（以前分成 a-canvas / b-columns 兩個方案）導回首頁
        if path.rstrip("/") in ("/a-canvas", "/b-columns"):
            query = self.path[len(path):]
            self.send_response(301)
            self.send_header("Location", "/" + query)
            self.end_headers()
            return
        if path == "/robots.txt":
            return self.send_text(200, robots_txt(site_base(self)), "text/plain; charset=utf-8")
        if path == "/sitemap.xml":
            return self.send_text(200, sitemap_xml(site_base(self)), "application/xml; charset=utf-8")
        if path in ("/", "/index.html"):
            with open(os.path.join(ROOT, "index.html"), encoding="utf-8") as f:
                page = f.read()
            snippet = ads_snippet()
            if snippet:
                page = page.replace("</head>", snippet + "</head>", 1)
            return self.send_text(200, page, "text/html; charset=utf-8")
        if path == "/api/auth/me":
            user = auth.get_user(self, ROOT)
            users.record(user, "seen")
            return self.send_json(200, {
                "user": user and {"email": user["email"], "name": user["name"]},
                "google": auth.google_configured(),
                "dev": auth.dev_available() and auth.is_local(self),
                "anonymous": allow_anonymous(),
            })
        if path == "/api/auth/google/start":
            location, cookie = auth.start(self, query)
            return self.redirect(location, [cookie])
        if path == "/api/auth/google/callback":
            location, cookies = auth.callback(self, query, ROOT, on_login=lambda u: users.record(u, "login"))
            return self.redirect(location, cookies)
        if path == "/api/status":
            c = cfg()
            return self.send_json(200, {"ready": bool(c["key"]), "model": c["model"]})
        if path in STATIC_FILES:
            return super().do_GET()
        return self.send_json(404, {"error": "not found"})

    def do_HEAD(self):
        # SimpleHTTPRequestHandler 的 HEAD 不經過 do_GET，一樣只放行白名單
        if self.path.split("?", 1)[0] in STATIC_FILES:
            return super().do_HEAD()
        self.send_response(404)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_POST(self):
        if self.path in ("/api/auth/dev", "/api/auth/logout"):
            if not auth.same_origin(self):
                return self.send_json(403, {"error": "forbidden"})
            base = auth.base_url(self)
            if self.path == "/api/auth/logout":
                return self.send_json_cookie(200, {"ok": True}, auth.clear_session_cookie(base))
            # 本機測試用的假帳號，不是 Google 帳號
            if not (auth.dev_available() and auth.is_local(self)):
                return self.send_json(404, {"error": "not found"})
            user = {"sub": "dev:local", "email": "dev@localhost", "name": "Local developer"}
            users.record(user, "login")
            return self.send_json_cookie(200, {"ok": True}, auth.session_cookie(ROOT, user, base))
        if self.path != "/api/ai":
            return self.send_json(404, {"error": "not found"})
        user = auth.get_user(self, ROOT)
        if not user:
            if not allow_anonymous():
                return self.send_json(401, {"error": "login_required"})
            user = anon_user(self)
        c = cfg()
        if not c["key"]:
            return self.send_json(503, {"error": "伺服器沒有設定 OPENAI_API_KEY"})
        try:
            n = int(self.headers.get("Content-Length", 0))
        except ValueError:
            n = -1
        if not 0 < n <= MAX_BODY:
            self.close_connection = True
            return self.send_json(413 if n > MAX_BODY else 400, {"error": "bad request"})
        try:
            messages = clean_messages(json.loads(self.rfile.read(n)))
        except Exception:
            messages = None
        if not messages:
            return self.send_json(400, {"error": "bad request"})
        anon = user["sub"].startswith("anon:")
        limit = env_int("ANON_DAILY_LIMIT", 30) if anon else daily_limit()
        if limit and users.ai_calls_today(user["sub"]) >= limit:
            return self.send_json(429, {"error": "daily_limit", "limit": limit})
        total = env_int("ANON_TOTAL_DAILY_LIMIT", 1000)
        if anon and total and users.anon_ai_calls_today() >= total:
            print(f"[ai] anonymous daily total reached ({total})", flush=True)
            return self.send_json(429, {"error": "busy"})
        users.record(user, "ai")

        payload = {
            "model": c["model"],
            "messages": messages,
            "response_format": {"type": "json_object"},
        }
        if c["effort"]:
            payload["reasoning_effort"] = c["effort"]
        req = urllib.request.Request(
            f"{c['base']}/chat/completions",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Authorization": f"Bearer {c['key']}", "Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                data = json.load(r)
            return self.send_json(200, {"content": data["choices"][0]["message"]["content"], "model": data.get("model")})
        # 上游的錯誤訊息只記在伺服器 log，不回給瀏覽器（可能含部分 key 或內部設定）
        except urllib.error.HTTPError as e:
            raw = e.read().decode("utf-8", "replace")
            try:
                detail = json.loads(raw)["error"]["message"]
            except Exception:
                detail = raw[:300]
            print(f"[ai] upstream HTTP {e.code}: {detail}", flush=True)
            code = e.code if e.code in (429, 503) else 502
            return self.send_json(code, {"error": f"AI service error ({e.code})"})
        except Exception as e:  # network, timeout, bad JSON
            print(f"[ai] upstream failed: {type(e).__name__}: {e}", flush=True)
            return self.send_json(502, {"error": "AI service unavailable"})

    def log_message(self, fmt, *args):
        if "/api/" in (self.path or ""):
            # 登入相關網址只記路徑：回呼網址裡有 Google 的一次性 code 和 state
            if self.path.startswith("/api/auth/") and args and isinstance(args[0], str):
                args = (re.sub(r"\?\S*", "", args[0]),) + args[1:]
            super().log_message(fmt, *args)


if __name__ == "__main__":
    c = cfg()
    print(f"WhatIfPlan → http://localhost:{PORT}/")
    print(f"OpenAI: {'已設定 key，模型 ' + c['model'] if c['key'] else '沒有 OPENAI_API_KEY，前端會改用示範資料'}")
    login = "Google" if auth.google_configured() else "未設定 GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET，無法登入"
    if auth.dev_available():
        login += "（另開啟本機測試帳號 DECISION_DEV_AUTH）"
    a = ads_cfg()
    print(f"Google Ads：{a['id'] + ('，登入轉換 ' + a['signup'] if a['signup'] else '') if a else '未設定 GOOGLE_ADS_ID，不載入'}")
    print(f"使用者：目前 {users.total() if os.path.exists(users.DB) else 0} 人（詳細統計：python3 users.py）")
    if allow_anonymous():
        login += f"；免登入開啟（每個 IP 每天 {env_int('ANON_DAILY_LIMIT', 30) or '不限'} 次，全部訪客每天 {env_int('ANON_TOTAL_DAILY_LIMIT', 1000) or '不限'} 次）"
    print(f"登入：{login}；本機回呼網址 http://localhost:{PORT}/api/auth/google/callback")
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
