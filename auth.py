"""Google 登入，不需要資料庫。

流程：authorization code + PKCE (S256)、state 用短效 cookie 綁定發起登入的瀏覽器、
ID token 裡檢查 nonce；登入成功後發一個 30 天的 session cookie。

設計：
- 登入中的嘗試（10 分鐘內有效）只放在記憶體，伺服器重啟就失效，請使用者重新登入即可。
- session 不存資料庫，改用 HMAC 簽章的 cookie（HttpOnly）。金鑰來自 SESSION_SECRET，
  沒設定就自動產生並存在專案根目錄的 .session-secret（伺服器不會送出 dotfile）。

環境變數（可放在 .env）：
    GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET   Google OAuth 用戶端（網頁應用程式）
    PUBLIC_BASE_URL     選填，對外網址，例如 https://decision.example.com；預設用請求的 Host
    SESSION_SECRET      選填，32 字元以上的隨機字串
    DECISION_DEV_AUTH   選填，true 時本機可用假帳號登入（只接受 127.0.0.1 的直接連線，測試用）。
                        PUBLIC_BASE_URL 是 https 時（正式環境）一律停用，經過反向代理的請求也不算本機。
"""
import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

SESSION_DAYS = 30
USER_COOKIE = "dt_u"
LOGIN_COOKIE = "dt_g"
LOGIN_COOKIE_PATH = "/api/auth/google"
LOGIN_TTL = 600

_pending = {}  # sha256(state) -> 登入嘗試
_lock = threading.Lock()
_secret = None


def b64url(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode("ascii")


def unb64url(s):
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def sha(s):
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


def google_configured():
    return bool(os.environ.get("GOOGLE_CLIENT_ID", "").strip() and os.environ.get("GOOGLE_CLIENT_SECRET", "").strip())


def dev_available():
    if os.environ.get("PUBLIC_BASE_URL", "").strip().lower().startswith("https://"):
        return False  # 正式環境不開放假帳號，即使誤設了 DECISION_DEV_AUTH
    return os.environ.get("DECISION_DEV_AUTH", "").strip().lower() == "true"


def secret(root):
    global _secret
    if _secret:
        return _secret
    env = os.environ.get("SESSION_SECRET", "").strip()
    if env:
        _secret = env.encode("utf-8")
        return _secret
    path = os.path.join(root, ".session-secret")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            _secret = f.read().strip().encode("utf-8")
    if not _secret:
        value = secrets.token_hex(32)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(value)
        _secret = value.encode("utf-8")
    return _secret


def base_url(handler):
    env = os.environ.get("PUBLIC_BASE_URL", "").strip().rstrip("/")
    if env:
        return env
    return f"http://{handler.headers.get('Host') or 'localhost'}"


def callback_url(base):
    return f"{base}/api/auth/google/callback"


def cookies(handler):
    # 不用 SimpleCookie：它遇到一個格式怪的 cookie 就會丟掉後面全部，
    # 而 localhost 不分 port 共用 cookie，其他本機專案的 cookie 也會一起送來
    out = {}
    for part in (handler.headers.get("Cookie") or "").split(";"):
        k, sep, v = part.strip().partition("=")
        if sep and k and k not in out:
            out[k] = v.strip().strip('"')
    return out


def cookie_header(name, value, path, max_age, secure):
    parts = [f"{name}={value}", f"Path={path}", f"Max-Age={max_age}", "HttpOnly", "SameSite=Lax"]
    if secure:
        parts.append("Secure")
    return "; ".join(parts)


# 只導回自己的首頁（可帶語言），避免被拿來轉址到別的網站
def safe_return_to(value):
    if value in ("/", "/?lang=en", "/?lang=ja", "/?lang=zh-Hant"):
        return value
    return "/"


def with_param(path, key, value):
    return path + ("&" if "?" in path else "?") + urllib.parse.urlencode({key: value})


# ---------- session cookie ----------
def make_session(root, user):
    payload = dict(user, exp=int(time.time()) + SESSION_DAYS * 86400)
    body = b64url(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    sig = b64url(hmac.new(secret(root), body.encode("ascii"), hashlib.sha256).digest())
    return f"{body}.{sig}"


def get_user(handler, root):
    value = cookies(handler).get(USER_COOKIE)
    if not value or "." not in value:
        return None
    body, sig = value.rsplit(".", 1)
    good = b64url(hmac.new(secret(root), body.encode("ascii"), hashlib.sha256).digest())
    if not hmac.compare_digest(sig, good):
        return None
    try:
        p = json.loads(unb64url(body))
    except Exception:
        return None
    if not isinstance(p, dict) or p.get("exp", 0) < time.time():
        return None
    return {"sub": p.get("sub"), "email": p.get("email"), "name": p.get("name")}


def session_cookie(root, user, base):
    return cookie_header(USER_COOKIE, make_session(root, user), "/", SESSION_DAYS * 86400, base.startswith("https://"))


def clear_session_cookie(base):
    return cookie_header(USER_COOKIE, "", "/", 0, base.startswith("https://"))


# ---------- Google ----------
def start(handler, query):
    """產生登入嘗試並回傳 (轉址網址, 要設定的 cookie)。只要求基本身分：openid email profile。"""
    base = base_url(handler)
    return_to = safe_return_to((query.get("return_to") or ["/"])[0])
    if not google_configured():
        return with_param(return_to, "login", "unavailable"), None
    # 同一個瀏覽器沿用原本的綁定值，開了好幾次登入時，哪一個分頁先完成都對得上
    existing = cookies(handler).get(LOGIN_COOKIE, "")
    browser = existing if re.fullmatch(r"[A-Za-z0-9_-]{40,64}", existing) else secrets.token_urlsafe(32)
    state, nonce = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(32)
    challenge = b64url(hashlib.sha256(verifier.encode("ascii")).digest())
    now = time.time()
    with _lock:
        for k in [k for k, v in _pending.items() if v["exp"] < now]:
            del _pending[k]
        _pending[sha(state)] = {"browser": sha(browser), "nonce": nonce, "verifier": verifier, "return_to": return_to, "exp": now + LOGIN_TTL}
    url = "https://accounts.google.com/o/oauth2/v2/auth?" + urllib.parse.urlencode({
        "client_id": os.environ["GOOGLE_CLIENT_ID"].strip(),
        "redirect_uri": callback_url(base),
        "response_type": "code",
        "scope": "openid email profile",
        "state": state,
        "nonce": nonce,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "prompt": "select_account",
    })
    return url, cookie_header(LOGIN_COOKIE, browser, LOGIN_COOKIE_PATH, LOGIN_TTL, base.startswith("https://"))


def log(msg):
    print(f"[login] {msg}", flush=True)


def callback(handler, query, root, on_login=None):
    """Google 導回來時呼叫。回傳 (轉址網址, 要設定的 cookies)。每個登入嘗試只能用一次。"""
    base = base_url(handler)
    secure = base.startswith("https://")
    clear_login = cookie_header(LOGIN_COOKIE, "", LOGIN_COOKIE_PATH, 0, secure)
    state = (query.get("state") or [""])[0]
    browser = cookies(handler).get(LOGIN_COOKIE)
    if not state or not browser:
        log(f"expired: missing {'state' if not state else 'browser cookie'}")
        return "/?login=expired", [clear_login]
    # 只有 state 和發起登入的瀏覽器都對得上才取出（並刪除），別人拿到 state 也用不掉
    with _lock:
        attempt = _pending.get(sha(state))
        if attempt and hmac.compare_digest(attempt["browser"], sha(browser)):
            del _pending[sha(state)]
        else:
            attempt = None
    if not attempt or attempt["exp"] < time.time():
        log("expired: no matching attempt for this state and browser (server restarted, used twice, or a newer attempt replaced it)" if not attempt else "expired: attempt older than 10 minutes")
        return "/?login=expired", [clear_login]
    return_to = attempt["return_to"]
    code = (query.get("code") or [""])[0]
    if query.get("error") or not code:
        log(f"cancelled: {(query.get('error') or ['no code'])[0]}")
        return with_param(return_to, "login", "cancelled"), [clear_login]
    claims = exchange_code(code, attempt["verifier"], callback_url(base), attempt["nonce"])
    if not claims:
        return with_param(return_to, "login", "failed"), [clear_login]
    log("ok")  # 不把 email 寫進 log；使用者資料只在 users.db
    if on_login:
        on_login(claims)
    return with_param(return_to, "login", "ok"), [clear_login, session_cookie(root, claims, base)]


def exchange_code(code, verifier, redirect_uri, nonce):
    """用 code 換 token 並檢查 ID token。token 直接從 Google 的 token 端點經 TLS 取得、
    並用 client secret 驗證，依 OpenID Connect Core 3.1.3.7 以 TLS 取代簽章驗證。"""
    client_id = os.environ["GOOGLE_CLIENT_ID"].strip()
    data = urllib.parse.urlencode({
        "code": code,
        "code_verifier": verifier,
        "client_id": client_id,
        "client_secret": os.environ["GOOGLE_CLIENT_SECRET"].strip(),
        "redirect_uri": redirect_uri,
        "grant_type": "authorization_code",
    }).encode("ascii")
    req = urllib.request.Request("https://oauth2.googleapis.com/token", data=data, headers={"Content-Type": "application/x-www-form-urlencoded"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            id_token = json.load(r).get("id_token") or ""
        p = json.loads(unb64url(id_token.split(".")[1]))
    except urllib.error.HTTPError as e:
        try:
            err = json.loads(e.read()).get("error", "")
        except Exception:
            err = ""
        log(f"failed: token endpoint HTTP {e.code} {err}")
        return None
    except Exception as e:
        log(f"failed: token exchange {type(e).__name__}: {e}")
        return None
    valid = (
        p.get("iss") in ("https://accounts.google.com", "accounts.google.com")
        and p.get("aud") == client_id
        and isinstance(p.get("exp"), (int, float)) and p["exp"] > time.time()
        and p.get("nonce") == nonce
        and p.get("email_verified") is True
        and isinstance(p.get("sub"), str) and p["sub"]
        and isinstance(p.get("email"), str)
    )
    if not valid:
        bad = [k for k, ok in (
            ("iss", p.get("iss") in ("https://accounts.google.com", "accounts.google.com")),
            ("aud", p.get("aud") == client_id),
            ("exp", isinstance(p.get("exp"), (int, float)) and p["exp"] > time.time()),
            ("nonce", p.get("nonce") == nonce),
            ("email_verified", p.get("email_verified") is True),
        ) if not ok]
        log(f"failed: ID token check {', '.join(bad) or 'sub/email missing'}")
        return None
    email = p["email"][:255]
    name = p.get("name") if isinstance(p.get("name"), str) and p.get("name") else email
    return {"sub": p["sub"], "email": email, "name": name[:255]}


# ---------- 其他 ----------
def same_origin(handler):
    origin = handler.headers.get("Origin")
    return not origin or origin == base_url(handler)


def is_local(handler):
    # 反向代理（nginx 等）轉來的請求來源也是 127.0.0.1，所以帶有轉送標頭的一律不算本機
    if any(handler.headers.get(h) for h in ("X-Forwarded-For", "X-Real-IP", "Forwarded")):
        return False
    return handler.client_address[0] in ("127.0.0.1", "::1")
