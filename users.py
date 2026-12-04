#!/usr/bin/env python3
"""使用者紀錄：用 Python 內建的 SQLite，存在專案根目錄的 .users.db（伺服器不會送出 dotfile）。

記什麼：
- users：每個登入過的 Google 帳號一列：第一次 / 最近一次出現、登入次數、AI 呼叫次數
- daily：每人每天一列：那天有沒有出現、呼叫幾次 AI（用來算每日 / 每週 / 每月活躍人數）

什麼時候記：Google 登入成功、開啟頁面（已登入）、每次呼叫 AI。
本機測試帳號（sub 以 dev: 開頭）會記下來，但統計時不算。

查看統計：
    python3 users.py            總人數、新使用者、活躍人數、最近 14 天每日活躍
    python3 users.py --list     另外列出每個使用者（含 email，只在本機看）
"""
import os
import sqlite3
import sys
import threading
import time
from datetime import datetime

ROOT = os.path.dirname(os.path.abspath(__file__))
DB = os.environ.get("USERS_DB") or os.path.join(ROOT, ".users.db")
TZ = None  # 用伺服器所在地的時區切「一天」
_lock = threading.Lock()
_ready = False


def _conn():
    global _ready
    c = sqlite3.connect(DB, timeout=10)
    if not _ready:
        c.execute("PRAGMA journal_mode=WAL")
        c.executescript("""
            CREATE TABLE IF NOT EXISTS users (
                sub TEXT PRIMARY KEY,
                email TEXT,
                name TEXT,
                first_seen INTEGER NOT NULL,
                last_seen INTEGER NOT NULL,
                logins INTEGER NOT NULL DEFAULT 0,
                ai_calls INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS daily (
                day TEXT NOT NULL,
                sub TEXT NOT NULL,
                ai_calls INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (day, sub)
            );
        """)
        try:
            os.chmod(DB, 0o600)
        except OSError:
            pass
        _ready = True
    return c


def _today(ts):
    return datetime.fromtimestamp(ts, TZ).strftime("%Y-%m-%d")


def today():
    return _today(time.time())


def record(user, kind):
    """kind: 'login' | 'seen' | 'ai'。寫入失敗只印警告，不影響使用者操作。回傳是否為新使用者。"""
    if not user or not user.get("sub"):
        return False
    now = int(time.time())
    login, ai = int(kind == "login"), int(kind == "ai")
    try:
        if user["sub"].startswith("anon:"):
            # 未登入的訪客只記每日次數（代號是每天換的雜湊），不進 users 表
            with _lock, _conn() as c:
                c.execute(
                    """INSERT INTO daily (day, sub, ai_calls) VALUES (?, ?, ?)
                       ON CONFLICT(day, sub) DO UPDATE SET ai_calls = ai_calls + excluded.ai_calls""",
                    (_today(now), user["sub"], ai),
                )
            return False
        with _lock, _conn() as c:
            new = c.execute("SELECT 1 FROM users WHERE sub = ?", (user["sub"],)).fetchone() is None
            c.execute(
                """INSERT INTO users (sub, email, name, first_seen, last_seen, logins, ai_calls) VALUES (?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(sub) DO UPDATE SET email = excluded.email, name = excluded.name, last_seen = excluded.last_seen,
                   logins = logins + excluded.logins, ai_calls = ai_calls + excluded.ai_calls""",
                (user["sub"], user.get("email"), user.get("name"), now, now, login, ai),
            )
            c.execute(
                """INSERT INTO daily (day, sub, ai_calls) VALUES (?, ?, ?)
                   ON CONFLICT(day, sub) DO UPDATE SET ai_calls = ai_calls + excluded.ai_calls""",
                (_today(now), user["sub"], ai),
            )
        if new and not user["sub"].startswith("dev:"):
            print(f"[users] 新使用者，目前共 {total()} 人", flush=True)
        return new
    except Exception as e:  # 統計壞掉不能讓網站跟著壞
        print(f"[users] 寫入失敗：{type(e).__name__}: {e}", flush=True)
        return False


REAL = "sub NOT LIKE 'dev:%' AND sub NOT LIKE 'anon:%'"
ANON = "sub LIKE 'anon:%'"


def anon_ai_calls_today():
    """所有未登入訪客今天加起來呼叫幾次 AI。讀取失敗時回傳 0。"""
    try:
        with _conn() as c:
            return c.execute(f"SELECT COALESCE(SUM(ai_calls), 0) FROM daily WHERE {ANON} AND day = ?", (today(),)).fetchone()[0]
    except Exception as e:
        print(f"[users] 讀取失敗：{type(e).__name__}: {e}", flush=True)
        return 0


def ai_calls_today(sub):
    """這個使用者今天已經呼叫幾次 AI（用來做每日上限）。讀取失敗時回傳 0，不擋使用者。"""
    try:
        with _conn() as c:
            row = c.execute("SELECT ai_calls FROM daily WHERE day = ? AND sub = ?", (_today(time.time()), sub)).fetchone()
        return row[0] if row else 0
    except Exception as e:
        print(f"[users] 讀取失敗：{type(e).__name__}: {e}", flush=True)
        return 0


def total():
    with _conn() as c:
        return c.execute(f"SELECT COUNT(*) FROM users WHERE {REAL}").fetchone()[0]


def stats():
    now = time.time()
    day = lambda d: _today(now - d * 86400)  # noqa: E731
    with _conn() as c:
        one = lambda sql, *a: c.execute(sql, a).fetchone()[0]  # noqa: E731
        s = {
            "total": one(f"SELECT COUNT(*) FROM users WHERE {REAL}"),
            "new_7d": one(f"SELECT COUNT(*) FROM users WHERE {REAL} AND first_seen >= ?", now - 7 * 86400),
            "new_30d": one(f"SELECT COUNT(*) FROM users WHERE {REAL} AND first_seen >= ?", now - 30 * 86400),
            "dau": one(f"SELECT COUNT(DISTINCT sub) FROM daily WHERE {REAL} AND day = ?", day(0)),
            "wau": one(f"SELECT COUNT(DISTINCT sub) FROM daily WHERE {REAL} AND day > ?", day(7)),
            "mau": one(f"SELECT COUNT(DISTINCT sub) FROM daily WHERE {REAL} AND day > ?", day(30)),
            "ai_calls": one(f"SELECT COALESCE(SUM(ai_calls), 0) FROM users WHERE {REAL}"),
            "days": c.execute(
                f"""SELECT day, COUNT(*), SUM(ai_calls) FROM daily WHERE {REAL} AND day > ? GROUP BY day ORDER BY day""", (day(14),)
            ).fetchall(),
            "anon_days": dict((d, (n, calls)) for d, n, calls in c.execute(
                f"""SELECT day, COUNT(*), SUM(ai_calls) FROM daily WHERE {ANON} AND day > ? GROUP BY day""", (day(14),)
            ).fetchall()),
        }
    return s


def main():
    if not os.path.exists(DB):
        print("還沒有任何紀錄（.users.db 不存在）。有人登入或使用後就會產生。")
        return
    s = stats()
    print(f"使用者總數　　{s['total']}")
    print(f"新使用者　　　近 7 天 {s['new_7d']}・近 30 天 {s['new_30d']}")
    print(f"活躍人數　　　今天 {s['dau']}・近 7 天 {s['wau']}・近 30 天 {s['mau']}")
    print(f"AI 呼叫總數　 {s['ai_calls']}")
    days = {d: (n, calls) for d, n, calls in s["days"]}
    if days or s["anon_days"]:
        print("\n最近 14 天（日期　登入者人數　AI 呼叫｜未登入訪客數　AI 呼叫）")
        for d in sorted(set(days) | set(s["anon_days"])):
            n, calls = days.get(d, (0, 0))
            an, acalls = s["anon_days"].get(d, (0, 0))
            print(f"  {d}　{n:>4}　{calls:>6}｜{an:>4}　{acalls:>6}")
    if "--list" in sys.argv:
        with _conn() as c:
            rows = c.execute(
                f"SELECT email, name, first_seen, last_seen, logins, ai_calls FROM users WHERE {REAL} ORDER BY last_seen DESC"
            ).fetchall()
        fmt = lambda ts: datetime.fromtimestamp(ts, TZ).strftime("%Y-%m-%d %H:%M")  # noqa: E731
        print("\n使用者（最近出現的在前）：email｜名字｜第一次｜最近｜登入｜AI 呼叫")
        for email, name, first, last, logins, calls in rows:
            print(f"  {email}｜{name}｜{fmt(first)}｜{fmt(last)}｜{logins}｜{calls}")


if __name__ == "__main__":
    main()
