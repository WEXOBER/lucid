import json
import os
import sqlite3
from datetime import datetime, date
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_ROOT / "data"
DB_PATH = DATA_DIR / "lucid.db"

DEFAULT_PRIVACY_APPS = [
    "1Password",
    "Keychain Access",
    "Passwords",
    "Bitwarden",
    "KeePassXC",
]

DEFAULT_PRIVACY_DOMAINS = [
    "accounts.google.com",
    "bank",
    "garantibbva",
    "isbank",
    "yapikredi",
    "akbank",
    "enpara",
    "paypal.com",
    "stripe.com",
]

DEFAULT_SHIELD_DOMAINS = [
    "youtube.com",
    "instagram.com",
    "x.com",
    "twitter.com",
    "reddit.com",
    "kick.com",
    "twitch.tv",
    "tiktok.com",
    "netflix.com",
    "skyshowtime.com",
]

DEFAULT_SHIELD_APPS = [
    "WhatsApp",
    "Discord",
    "Steam",
    "Telegram",
    "Epic Games Launcher",
    "League of Legends",
]

DEFAULT_SETTINGS = {
    "user_name": "",
    "poll_interval_sec": "5",
    "idle_threshold_sec": "120",
    "daily_focus_target_minutes": "240",
    "collector_paused": "false",
    "shield_enabled": "true",
    "shield_domains": json.dumps(DEFAULT_SHIELD_DOMAINS),
    "shield_app_blocker_enabled": "true",
    "shield_blocked_apps": json.dumps(DEFAULT_SHIELD_APPS),
    "shield_smart_yt_study": "true",
    "shield_bedtime_enabled": "true",
    "shield_bedtime_start": "22:00",
    "shield_bedtime_end": "06:00",
    "ai_provider": "none",  # none | gemini | openai
    "ai_api_key": "",
    "ai_model": "",
    "privacy_apps": json.dumps(DEFAULT_PRIVACY_APPS),
    "privacy_domains": json.dumps(DEFAULT_PRIVACY_DOMAINS),
    "custom_focus_keywords": json.dumps([]),
    "custom_drift_keywords": json.dumps([]),
}


def get_connection() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def init_db() -> None:
    conn = get_connection()
    with conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp TEXT NOT NULL,
                day TEXT NOT NULL,
                app_name TEXT NOT NULL,
                window_title TEXT DEFAULT '',
                url TEXT DEFAULT '',
                domain TEXT DEFAULT '',
                page_title TEXT DEFAULT '',
                media_title TEXT DEFAULT '',
                media_artist TEXT DEFAULT '',
                media_app TEXT DEFAULT '',
                idle_seconds INTEGER DEFAULT 0,
                duration_seconds INTEGER DEFAULT 5,
                is_demo INTEGER DEFAULT 0,
                source TEXT DEFAULT 'live',
                bg_call_app TEXT DEFAULT ''
            );

            CREATE INDEX IF NOT EXISTS idx_events_day ON events(day);
            CREATE INDEX IF NOT EXISTS idx_events_ts ON events(timestamp);

            CREATE TABLE IF NOT EXISTS intent_overrides (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                day TEXT NOT NULL,
                session_key TEXT NOT NULL,
                intent TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE(day, session_key)
            );

            CREATE TABLE IF NOT EXISTS recall_dismissals (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                day TEXT NOT NULL,
                candidate_key TEXT NOT NULL,
                status TEXT NOT NULL, -- dismissed | promoted
                updated_at TEXT NOT NULL,
                UNIQUE(day, candidate_key)
            );

            CREATE TABLE IF NOT EXISTS dots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                summary TEXT DEFAULT '',
                recall_note TEXT DEFAULT '',
                source_url TEXT DEFAULT '',
                source_app TEXT DEFAULT '',
                source_type TEXT DEFAULT 'note', -- video | article | deep_work | music | note
                tags TEXT DEFAULT '[]', -- JSON array of strings
                day TEXT NOT NULL,
                duration_seconds INTEGER DEFAULT 0,
                candidate_key TEXT DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                is_demo INTEGER DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS dot_links (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                source_id INTEGER NOT NULL,
                target_id INTEGER NOT NULL,
                reason TEXT DEFAULT '',
                link_type TEXT DEFAULT 'manual', -- manual | tag | ai
                created_at TEXT NOT NULL,
                FOREIGN KEY(source_id) REFERENCES dots(id) ON DELETE CASCADE,
                FOREIGN KEY(target_id) REFERENCES dots(id) ON DELETE CASCADE,
                UNIQUE(source_id, target_id)
            );

            CREATE TABLE IF NOT EXISTS dot_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                dot_id INTEGER NOT NULL,
                day TEXT NOT NULL,
                start_hhmm TEXT DEFAULT '',
                end_hhmm TEXT DEFAULT '',
                duration_seconds INTEGER DEFAULT 0,
                title TEXT NOT NULL,
                source TEXT DEFAULT '',
                url TEXT DEFAULT '',
                thumbnail_url TEXT DEFAULT '',
                FOREIGN KEY(dot_id) REFERENCES dots(id) ON DELETE CASCADE,
                UNIQUE(dot_id, day, start_hhmm, title)
            );

            CREATE INDEX IF NOT EXISTS idx_dot_logs_dot ON dot_logs(dot_id, day);

            CREATE TABLE IF NOT EXISTS graph_sync_days (
                day TEXT PRIMARY KEY,
                event_count INTEGER DEFAULT 0,
                synced_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS daily_reflections (
                day TEXT PRIMARY KEY,
                intention TEXT DEFAULT '',
                reflection TEXT DEFAULT '',
                ai_analysis TEXT DEFAULT '',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS daily_plans (
                day TEXT PRIMARY KEY,
                target_minutes INTEGER NOT NULL,
                focus_theme TEXT DEFAULT '',
                reward_note TEXT DEFAULT '',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS daily_tasks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                day TEXT NOT NULL,
                title TEXT NOT NULL,
                category TEXT DEFAULT 'study',
                target_minutes INTEGER DEFAULT 0,
                completed INTEGER DEFAULT 0,
                priority TEXT DEFAULT 'normal',
                platforms TEXT DEFAULT '[]',
                manual_seconds INTEGER DEFAULT 0,
                timer_started_at TEXT DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_daily_tasks_day ON daily_tasks(day);

            CREATE TABLE IF NOT EXISTS topic_overrides (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                day TEXT NOT NULL,
                block_key TEXT NOT NULL,
                title TEXT NOT NULL,
                color TEXT DEFAULT '',
                updated_at TEXT NOT NULL,
                UNIQUE(day, block_key)
            );

            CREATE TABLE IF NOT EXISTS ai_chapters (
                day TEXT PRIMARY KEY,
                chapters_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS shield_passes (
                domain TEXT PRIMARY KEY,
                expires_at REAL NOT NULL,
                minutes INTEGER DEFAULT 3,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS parking_lot (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                day TEXT NOT NULL,
                text TEXT NOT NULL,
                source_domain TEXT DEFAULT '',
                source_url TEXT DEFAULT '',
                done INTEGER DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_parking_lot_day ON parking_lot(day);

            CREATE TABLE IF NOT EXISTS shield_reflections (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                day TEXT NOT NULL,
                domain TEXT DEFAULT '',
                word_count INTEGER DEFAULT 0,
                text TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            """
        )
        for key, val in DEFAULT_SETTINGS.items():
            conn.execute(
                "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)",
                (key, val),
            )
        # Safe migration for existing DBs
        cols = [r["name"] for r in conn.execute("PRAGMA table_info(events)").fetchall()]
        if "source" not in cols:
            conn.execute("ALTER TABLE events ADD COLUMN source TEXT DEFAULT 'live'")
        if "bg_call_app" not in cols:
            conn.execute("ALTER TABLE events ADD COLUMN bg_call_app TEXT DEFAULT ''")
        dot_cols = [r["name"] for r in conn.execute("PRAGMA table_info(dots)").fetchall()]
        if "recall_question" not in dot_cols:
            conn.execute("ALTER TABLE dots ADD COLUMN recall_question TEXT DEFAULT ''")
        if "recall_mastered" not in dot_cols:
            conn.execute("ALTER TABLE dots ADD COLUMN recall_mastered INTEGER DEFAULT 0")
        task_cols = [r["name"] for r in conn.execute("PRAGMA table_info(daily_tasks)").fetchall()]
        if "platforms" not in task_cols:
            conn.execute("ALTER TABLE daily_tasks ADD COLUMN platforms TEXT DEFAULT '[]'")
        if "manual_seconds" not in task_cols:
            conn.execute("ALTER TABLE daily_tasks ADD COLUMN manual_seconds INTEGER DEFAULT 0")
        if "timer_started_at" not in task_cols:
            conn.execute("ALTER TABLE daily_tasks ADD COLUMN timer_started_at TEXT DEFAULT ''")
    conn.close()


def get_all_settings() -> Dict[str, Any]:
    conn = get_connection()
    rows = conn.execute("SELECT key, value FROM settings").fetchall()
    conn.close()
    raw = {r["key"]: r["value"] for r in rows}
    parsed: Dict[str, Any] = {}
    for k, default_v in DEFAULT_SETTINGS.items():
        val = raw.get(k, default_v)
        if k in ("privacy_apps", "privacy_domains", "custom_focus_keywords", "custom_drift_keywords", "shield_domains", "shield_blocked_apps"):
            try:
                parsed[k] = json.loads(val)
            except Exception:
                parsed[k] = []
        elif k in ("poll_interval_sec", "idle_threshold_sec"):
            try:
                parsed[k] = int(val)
            except Exception:
                parsed[k] = int(default_v)
        elif k in ("collector_paused", "shield_enabled", "shield_bedtime_enabled", "shield_smart_yt_study", "shield_app_blocker_enabled"):
            parsed[k] = val.lower() == "true"
        else:
            parsed[k] = val
    return parsed


def update_settings(updates: Dict[str, Any]) -> Dict[str, Any]:
    conn = get_connection()
    with conn:
        for k, v in updates.items():
            if k not in DEFAULT_SETTINGS:
                continue
            if isinstance(v, (list, dict)):
                s_val = json.dumps(v, ensure_ascii=False)
            elif isinstance(v, bool):
                s_val = "true" if v else "false"
            else:
                s_val = str(v)
            conn.execute(
                "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (k, s_val),
            )
    conn.close()
    return get_all_settings()


def insert_event(event: Dict[str, Any]) -> int:
    conn = get_connection()
    with conn:
        cur = conn.execute(
            """
            INSERT INTO events (
                timestamp, day, app_name, window_title, url, domain, page_title,
                media_title, media_artist, media_app, idle_seconds, duration_seconds, is_demo, source, bg_call_app
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                event["timestamp"],
                event["day"],
                event["app_name"],
                event.get("window_title", ""),
                event.get("url", ""),
                event.get("domain", ""),
                event.get("page_title", ""),
                event.get("media_title", ""),
                event.get("media_artist", ""),
                event.get("media_app", ""),
                int(event.get("idle_seconds", 0)),
                int(event.get("duration_seconds", 5)),
                int(event.get("is_demo", 0)),
                event.get("source", "live"),
                event.get("bg_call_app", ""),
            ),
        )
        row_id = cur.lastrowid
    conn.close()
    return int(row_id or 0)


def replace_imported_events(source: str, min_day: str, events: List[Dict[str, Any]]) -> int:
    conn = get_connection()
    with conn:
        conn.execute(
            "DELETE FROM events WHERE source = ? AND day >= ?",
            (source, min_day),
        )
        rows = [
            (
                ev["timestamp"],
                ev["day"],
                ev["app_name"],
                ev.get("window_title", ""),
                ev.get("url", ""),
                ev.get("domain", ""),
                ev.get("page_title", ""),
                ev.get("media_title", ""),
                ev.get("media_artist", ""),
                ev.get("media_app", ""),
                int(ev.get("idle_seconds", 0)),
                int(ev.get("duration_seconds", 60)),
                0,
                source,
            )
            for ev in events
        ]
        conn.executemany(
            """
            INSERT INTO events (
                timestamp, day, app_name, window_title, url, domain, page_title,
                media_title, media_artist, media_app, idle_seconds, duration_seconds, is_demo, source
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            rows,
        )
    conn.close()
    return len(rows)


def get_days_with_source(source: str) -> set:
    conn = get_connection()
    rows = conn.execute(
        "SELECT DISTINCT day FROM events WHERE source = ?",
        (source,),
    ).fetchall()
    conn.close()
    return {r["day"] for r in rows if r["day"]}


def get_events_for_day(day_str: str) -> List[Dict[str, Any]]:
    conn = get_connection()
    rows = conn.execute(
        "SELECT * FROM events WHERE day = ? ORDER BY timestamp ASC",
        (day_str,),
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def get_available_days() -> List[str]:
    conn = get_connection()
    rows = conn.execute(
        """
        SELECT DISTINCT day FROM events
        UNION
        SELECT DISTINCT day FROM dots
        ORDER BY day DESC
        """
    ).fetchall()
    conn.close()
    today_str = date.today().isoformat()
    days = [r["day"] for r in rows if r["day"]]
    if today_str not in days:
        days.insert(0, today_str)
    return sorted(set(days), reverse=True)


def set_intent_override(day_str: str, session_key: str, intent: str) -> None:
    conn = get_connection()
    now = datetime.now().isoformat(timespec="seconds")
    with conn:
        conn.execute(
            """
            INSERT INTO intent_overrides (day, session_key, intent, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(day, session_key) DO UPDATE SET intent=excluded.intent, updated_at=excluded.updated_at
            """,
            (day_str, session_key, intent, now),
        )
    conn.close()


def get_intent_overrides(day_str: str) -> Dict[str, str]:
    conn = get_connection()
    rows = conn.execute(
        "SELECT session_key, intent FROM intent_overrides WHERE day = ?",
        (day_str,),
    ).fetchall()
    conn.close()
    return {r["session_key"]: r["intent"] for r in rows}


def set_recall_status(day_str: str, candidate_key: str, status: str) -> None:
    conn = get_connection()
    now = datetime.now().isoformat(timespec="seconds")
    with conn:
        conn.execute(
            """
            INSERT INTO recall_dismissals (day, candidate_key, status, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(day, candidate_key) DO UPDATE SET status=excluded.status, updated_at=excluded.updated_at
            """,
            (day_str, candidate_key, status, now),
        )
    conn.close()


def get_recall_statuses(day_str: str) -> Dict[str, str]:
    conn = get_connection()
    rows = conn.execute(
        "SELECT candidate_key, status FROM recall_dismissals WHERE day = ?",
        (day_str,),
    ).fetchall()
    conn.close()
    return {r["candidate_key"]: r["status"] for r in rows}


def create_dot(payload: Dict[str, Any]) -> Dict[str, Any]:
    conn = get_connection()
    now = datetime.now().isoformat(timespec="seconds")
    tags = payload.get("tags") or []
    if isinstance(tags, str):
        tags = [t.strip().lower().lstrip("#") for t in tags.split(",") if t.strip()]
    else:
        tags = [str(t).strip().lower().lstrip("#") for t in tags if str(t).strip()]
    tags = sorted(set(tags))

    day_str = payload.get("day") or date.today().isoformat()
    candidate_key = payload.get("candidate_key") or ""

    with conn:
        cur = conn.execute(
            """
            INSERT INTO dots (
                title, summary, recall_note, recall_question, recall_mastered, source_url, source_app, source_type,
                tags, day, duration_seconds, candidate_key, created_at, updated_at, is_demo
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                payload["title"].strip(),
                payload.get("summary", "").strip(),
                payload.get("recall_note", "").strip(),
                payload.get("recall_question", "").strip(),
                int(payload.get("recall_mastered", 0)),
                payload.get("source_url", "").strip(),
                payload.get("source_app", "").strip(),
                payload.get("source_type", "note"),
                json.dumps(tags, ensure_ascii=False),
                day_str,
                int(payload.get("duration_seconds", 0)),
                candidate_key,
                now,
                now,
                int(payload.get("is_demo", 0)),
            ),
        )
        dot_id = int(cur.lastrowid or 0)

        if candidate_key:
            conn.execute(
                """
                INSERT INTO recall_dismissals (day, candidate_key, status, updated_at)
                VALUES (?, ?, 'promoted', ?)
                ON CONFLICT(day, candidate_key) DO UPDATE SET status='promoted', updated_at=excluded.updated_at
                """,
                (day_str, candidate_key, now),
            )

        linked_ids = payload.get("linked_dot_ids") or []
        for tid in linked_ids:
            try:
                tid_int = int(tid)
                if tid_int != dot_id:
                    a, b = min(dot_id, tid_int), max(dot_id, tid_int)
                    conn.execute(
                        """
                        INSERT OR IGNORE INTO dot_links (source_id, target_id, reason, link_type, created_at)
                        VALUES (?, ?, ?, 'manual', ?)
                        """,
                        (a, b, "Manuel bağlantı", now),
                    )
            except Exception:
                pass
    conn.close()
    return get_dot(dot_id) or {}


def get_dot(dot_id: int) -> Optional[Dict[str, Any]]:
    conn = get_connection()
    row = conn.execute("SELECT * FROM dots WHERE id = ?", (dot_id,)).fetchone()
    conn.close()
    if not row:
        return None
    d = dict(row)
    try:
        d["tags"] = json.loads(d.get("tags") or "[]")
    except Exception:
        d["tags"] = []
    return d


def list_dots(search: str = "") -> List[Dict[str, Any]]:
    conn = get_connection()
    if search.strip():
        q = f"%{search.strip()}%"
        rows = conn.execute(
            """
            SELECT * FROM dots
            WHERE title LIKE ? OR summary LIKE ? OR recall_note LIKE ? OR tags LIKE ? OR source_url LIKE ?
            ORDER BY created_at DESC
            """,
            (q, q, q, q, q),
        ).fetchall()
    else:
        rows = conn.execute("SELECT * FROM dots ORDER BY created_at DESC").fetchall()
    conn.close()
    result = []
    for r in rows:
        d = dict(r)
        try:
            d["tags"] = json.loads(d.get("tags") or "[]")
        except Exception:
            d["tags"] = []
        result.append(d)
    return result


def update_dot(dot_id: int, payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    existing = get_dot(dot_id)
    if not existing:
        return None
    tags = payload.get("tags", existing["tags"])
    if isinstance(tags, str):
        tags = [t.strip().lower().lstrip("#") for t in tags.split(",") if t.strip()]
    else:
        tags = [str(t).strip().lower().lstrip("#") for t in tags if str(t).strip()]
    tags = sorted(set(tags))

    now = datetime.now().isoformat(timespec="seconds")
    conn = get_connection()
    with conn:
        conn.execute(
            """
            UPDATE dots
            SET title = ?, summary = ?, recall_note = ?, recall_question = ?, recall_mastered = ?, tags = ?, source_type = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                payload.get("title", existing["title"]).strip(),
                payload.get("summary", existing["summary"]).strip(),
                payload.get("recall_note", existing["recall_note"]).strip(),
                payload.get("recall_question", existing.get("recall_question", "")).strip(),
                int(payload.get("recall_mastered", existing.get("recall_mastered", 0))),
                json.dumps(tags, ensure_ascii=False),
                payload.get("source_type", existing["source_type"]),
                now,
                dot_id,
            ),
        )
    conn.close()
    return get_dot(dot_id)


def delete_dot(dot_id: int) -> bool:
    conn = get_connection()
    with conn:
        conn.execute("DELETE FROM dot_logs WHERE dot_id = ?", (dot_id,))
        conn.execute("DELETE FROM dot_links WHERE source_id = ? OR target_id = ?", (dot_id, dot_id))
        cur = conn.execute("DELETE FROM dots WHERE id = ?", (dot_id,))
        deleted = cur.rowcount > 0
    conn.close()
    return deleted


def add_dot_logs(dot_id: int, logs: List[Dict[str, Any]]) -> int:
    if not logs:
        return 0
    conn = get_connection()
    inserted = 0
    with conn:
        for lg in logs:
            title = str(lg.get("title") or "").strip()[:220]
            day = str(lg.get("day") or "").strip()
            if not title or not day:
                continue
            start_hhmm = str(lg.get("start_hhmm") or "").strip()[:10]
            end_hhmm = str(lg.get("end_hhmm") or "").strip()[:10]
            dur = max(0, int(lg.get("duration_seconds") or 0))
            source = str(lg.get("source") or "").strip()[:80]
            url = str(lg.get("url") or "").strip()[:400]
            thumb = str(lg.get("thumbnail_url") or "").strip()[:300]
            conn.execute(
                """
                INSERT INTO dot_logs (dot_id, day, start_hhmm, end_hhmm, duration_seconds, title, source, url, thumbnail_url)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(dot_id, day, start_hhmm, title) DO UPDATE SET
                    end_hhmm = CASE WHEN excluded.duration_seconds >= dot_logs.duration_seconds THEN excluded.end_hhmm ELSE dot_logs.end_hhmm END,
                    duration_seconds = MAX(dot_logs.duration_seconds, excluded.duration_seconds),
                    url = CASE WHEN excluded.url != '' THEN excluded.url ELSE dot_logs.url END,
                    thumbnail_url = CASE WHEN excluded.thumbnail_url != '' THEN excluded.thumbnail_url ELSE dot_logs.thumbnail_url END
                """,
                (dot_id, day, start_hhmm, end_hhmm, dur, title, source, url, thumb),
            )
            inserted += 1
    conn.close()
    return inserted


def get_all_dot_logs_map() -> Dict[int, List[Dict[str, Any]]]:
    conn = get_connection()
    rows = conn.execute(
        "SELECT * FROM dot_logs ORDER BY day DESC, start_hhmm ASC"
    ).fetchall()
    conn.close()
    out: Dict[int, List[Dict[str, Any]]] = {}
    for r in rows:
        d = dict(r)
        out.setdefault(int(d["dot_id"]), []).append(d)
    return out


def mark_graph_day_synced(day_str: str, event_count: int) -> None:
    now = datetime.now().isoformat(timespec="seconds")
    conn = get_connection()
    with conn:
        conn.execute(
            """
            INSERT INTO graph_sync_days (day, event_count, synced_at)
            VALUES (?, ?, ?)
            ON CONFLICT(day) DO UPDATE SET event_count=excluded.event_count, synced_at=excluded.synced_at
            """,
            (day_str, int(event_count), now),
        )
    conn.close()


def get_graph_sync_days() -> Dict[str, Dict[str, Any]]:
    conn = get_connection()
    rows = conn.execute("SELECT day, event_count, synced_at FROM graph_sync_days").fetchall()
    conn.close()
    return {r["day"]: dict(r) for r in rows}


def clear_graph_sync_days() -> None:
    conn = get_connection()
    with conn:
        conn.execute("DELETE FROM graph_sync_days")
    conn.close()


def get_day_event_count(day_str: str) -> int:
    conn = get_connection()
    row = conn.execute("SELECT COUNT(*) AS c FROM events WHERE day = ?", (day_str,)).fetchone()
    conn.close()
    return int(row["c"]) if row else 0


def create_dot_link(source_id: int, target_id: int, reason: str = "", link_type: str = "manual") -> bool:
    if source_id == target_id:
        return False
    a, b = min(int(source_id), int(target_id)), max(int(source_id), int(target_id))
    now = datetime.now().isoformat(timespec="seconds")
    conn = get_connection()
    with conn:
        conn.execute(
            """
            INSERT OR IGNORE INTO dot_links (source_id, target_id, reason, link_type, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (a, b, reason, link_type, now),
        )
    conn.close()
    return True


def delete_dot_link(source_id: int, target_id: int) -> bool:
    a, b = min(int(source_id), int(target_id)), max(int(source_id), int(target_id))
    conn = get_connection()
    with conn:
        cur = conn.execute(
            "DELETE FROM dot_links WHERE source_id = ? AND target_id = ?",
            (a, b),
        )
        ok = cur.rowcount > 0
    conn.close()
    return ok


_GENERIC_META_TAGS = {
    "youtube", "video", "google", "arama", "google-arama", "bilgi", "egitim", "eğitim",
    "ogrenme", "öğrenme", "arastirma", "araştırma", "genel", "makale", "not", "ders",
    "turkce", "türkçe", "web", "internet", "icerik", "içerik", "rehber", "analiz",
}

_CLUSTER_RULES = [
    ("math", "Matematik & Lineer Cebir", "#30d158", (
        "lineer", "linear", "cebir", "algebra", "matris", "matrix", "vektör", "vektor",
        "matematik", "math", "calculus", "sowiso", "eigen", "türev", "integral", "geometri",
    )),
    ("coding", "Yazılım, AI & Teknoloji", "#0a84ff", (
        "yazılım", "kodlama", "coding", "python", "javascript", "github", "git", "ssh",
        "terminal", "programming", "yapay-zeka", "yapay zeka", "gemini", "claude", "chatgpt",
        "ai", "api", "lucid", "uygulama", "veri merkezi", "data center", "bilgisayar", "linux",
        "algoritma", "radboud", "brightspace", "donanım", "macbook", "teknoloji",
    )),
    ("finance", "Finans, Altın & Kripto", "#ff9f0a", (
        "altın", "altin", "gümüş", "gumus", "kripto", "crypto", "bitcoin", "btc", "borsa",
        "hisse", "yatırım", "yatirim", "finans", "ekonomi", "enflasyon", "dolar", "euro",
        "faiz", "banka", "cihat", "piyasa", "zengin baba", "trading", "ing",
    )),
    ("english", "İngilizce & Dil Edinimi", "#64d2ff", (
        "ingilizce", "english", "comprehensible", "kelime", "vocabulary", "ielts", "toefl",
        "c1", "b2", "listening", "speaking", "dil edinimi", "dil öğrenme", "grammar", "vlasta",
    )),
    ("mind", "Verimlilik & Psikoloji", "#bf5af2", (
        "adhd", "dehb", "verimlilik", "odak", "focus", "ekran süresi", "screen time", "detoks",
        "psikoloji", "bilişsel", "alışkanlık", "zihin", "dopamin", "uyku", "motivasyon", "perma",
        "planlama", "stres", "beyin", "nörobilim", "kişisel gelişim",
    )),
    ("culture", "Felsefe, Tarih & Edebiyat", "#ff6961", (
        "felsefe", "tarih", "edebiyat", "şiir", "siir", "roman", "kitap", "dücane", "ismet özel",
        "livaneli", "köroğlu", "sunay akın", "ümit yaşar", "din", "kuran", "ayetel", "nostalji",
        "sosyoloji", "kültür", "siyaset", "belgesel", "mitoloji", "sanat tarihi",
    )),
    ("music", "Müzik & Enstrüman", "#ffd60a", (
        "müzik", "muzik", "gitar", "ukulele", "akor", "chord", "perdesiz", "makam", "taksim",
        "şarkı", "sarki", "piyano", "nota", "ritim", "beste", "vokal", "sinatra",
    )),
]


def _classify_dot_cluster(dot: Dict[str, Any]) -> Tuple[str, str, str]:
    hay = (
        f"{dot.get('title', '')} {' '.join(dot.get('tags') or [])} "
        f"{(dot.get('summary') or '')[:220]}"
    ).lower()
    best = ("general", "Bilim & Genel Keşif", "#94a3b8")
    best_score = 0
    for cid, label, color, kws in _CLUSTER_RULES:
        sc = sum(1 for kw in kws if kw in hay)
        if sc > best_score:
            best_score = sc
            best = (cid, label, color)
    return best


def get_graph_data() -> Dict[str, Any]:
    dots = list_dots()
    logs_map = get_all_dot_logs_map()
    conn = get_connection()
    explicit_links = [
        dict(r) for r in conn.execute("SELECT * FROM dot_links").fetchall()
    ]
    conn.close()

    # Enrich each Dot with exact per-day consumption breakdown, duration & semantic domain cluster
    for d in dots:
        d_logs = logs_map.get(int(d["id"]), [])
        by_day: Dict[str, Dict[str, Any]] = {}
        total_sec = 0
        for lg in d_logs:
            day_k = lg["day"]
            sec = int(lg.get("duration_seconds") or 0)
            total_sec += sec
            grp = by_day.setdefault(
                day_k,
                {"day": day_k, "total_seconds": 0, "log_count": 0, "logs": []},
            )
            grp["total_seconds"] += sec
            grp["log_count"] += 1
            grp["logs"].append(lg)

        day_breakdown = sorted(by_day.values(), key=lambda x: x["day"], reverse=True)
        cid, clabel, ccolor = _classify_dot_cluster(d)
        d["logs"] = d_logs
        d["day_breakdown"] = day_breakdown
        d["total_seconds"] = total_sec if total_sec > 0 else int(d.get("duration_seconds") or 0)
        d["days_count"] = len(day_breakdown) if day_breakdown else (1 if d.get("day") else 0)
        d["log_count"] = len(d_logs)
        d["last_day"] = day_breakdown[0]["day"] if day_breakdown else (d.get("day") or "")
        d["cluster_id"] = cid
        d["cluster_label"] = clabel
        d["cluster_color"] = ccolor

    links: List[Dict[str, Any]] = []
    seen_pairs = set()

    for lnk in explicit_links:
        pair = (min(lnk["source_id"], lnk["target_id"]), max(lnk["source_id"], lnk["target_id"]))
        seen_pairs.add(pair)
        links.append(
            {
                "source": pair[0],
                "target": pair[1],
                "reason": lnk.get("reason") or "Bağlantılı dot",
                "type": lnk.get("link_type") or "manual",
            }
        )

    # Auto-link dots sharing specific non-generic tags (capped per node so dense tags never form a hairball!)
    tag_link_deg: Dict[int, int] = {}
    for i in range(len(dots)):
        tags_i = {t for t in (dots[i].get("tags") or []) if t not in _GENERIC_META_TAGS}
        if not tags_i:
            continue
        id_i = int(dots[i]["id"])
        for j in range(i + 1, len(dots)):
            id_j = int(dots[j]["id"])
            if tag_link_deg.get(id_i, 0) >= 4 or tag_link_deg.get(id_j, 0) >= 4:
                continue
            tags_j = {t for t in (dots[j].get("tags") or []) if t not in _GENERIC_META_TAGS}
            shared = sorted(tags_i.intersection(tags_j))
            if shared:
                pair = (min(id_i, id_j), max(id_i, id_j))
                if pair not in seen_pairs:
                    seen_pairs.add(pair)
                    tag_link_deg[id_i] = tag_link_deg.get(id_i, 0) + 1
                    tag_link_deg[id_j] = tag_link_deg.get(id_j, 0) + 1
                    links.append(
                        {
                            "source": pair[0],
                            "target": pair[1],
                            "reason": "Ortak kavram: #" + ", #".join(shared[:2]),
                            "type": "tag",
                        }
                    )

    # Tag stats (excluding meta-tags from top filter noise)
    tag_counts: Dict[str, int] = {}
    for d in dots:
        for t in d.get("tags") or []:
            if t not in _GENERIC_META_TAGS:
                tag_counts[t] = tag_counts.get(t, 0) + 1

    return {
        "nodes": dots,
        "links": links,
        "tags": sorted(
            [{"tag": k, "count": v} for k, v in tag_counts.items()],
            key=lambda x: (-x["count"], x["tag"]),
        ),
    }


def get_reflection(day_str: str) -> Dict[str, Any]:
    conn = get_connection()
    row = conn.execute(
        "SELECT * FROM daily_reflections WHERE day = ?", (day_str,)
    ).fetchone()
    conn.close()
    if not row:
        return {"day": day_str, "intention": "", "reflection": "", "ai_analysis": "", "updated_at": ""}
    return dict(row)


def save_reflection(
    day_str: str,
    intention: Optional[str] = None,
    reflection: Optional[str] = None,
    ai_analysis: Optional[str] = None,
) -> Dict[str, Any]:
    existing = get_reflection(day_str)
    now = datetime.now().isoformat(timespec="seconds")
    new_intention = existing["intention"] if intention is None else intention
    new_reflection = existing["reflection"] if reflection is None else reflection
    new_ai = existing["ai_analysis"] if ai_analysis is None else ai_analysis
    conn = get_connection()
    with conn:
        conn.execute(
            """
            INSERT INTO daily_reflections (day, intention, reflection, ai_analysis, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(day) DO UPDATE SET
                intention=excluded.intention,
                reflection=excluded.reflection,
                ai_analysis=excluded.ai_analysis,
                updated_at=excluded.updated_at
            """,
            (day_str, new_intention, new_reflection, new_ai, now),
        )
    conn.close()
    return get_reflection(day_str)


# ---------- Daily Focus Plan & Tasks (Glass Bottle Goal) ----------
def get_daily_plan(day_str: str) -> Dict[str, Any]:
    conn = get_connection()
    row = conn.execute("SELECT * FROM daily_plans WHERE day = ?", (day_str,)).fetchone()
    conn.close()
    if row:
        return dict(row)
    settings = get_all_settings()
    try:
        default_min = max(30, min(720, int(settings.get("daily_focus_target_minutes", 240))))
    except Exception:
        default_min = 240
    return {
        "day": day_str,
        "target_minutes": default_min,
        "focus_theme": "",
        "reward_note": "",
        "updated_at": "",
    }


def save_daily_plan(
    day_str: str,
    target_minutes: Optional[int] = None,
    focus_theme: Optional[str] = None,
    reward_note: Optional[str] = None,
) -> Dict[str, Any]:
    existing = get_daily_plan(day_str)
    now = datetime.now().isoformat(timespec="seconds")
    new_target = existing["target_minutes"] if target_minutes is None else max(30, min(720, int(target_minutes)))
    new_theme = existing["focus_theme"] if focus_theme is None else str(focus_theme).strip()[:300]
    new_reward = existing["reward_note"] if reward_note is None else str(reward_note).strip()[:240]

    conn = get_connection()
    with conn:
        conn.execute(
            """
            INSERT INTO daily_plans (day, target_minutes, focus_theme, reward_note, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(day) DO UPDATE SET
                target_minutes=excluded.target_minutes,
                focus_theme=excluded.focus_theme,
                reward_note=excluded.reward_note,
                updated_at=excluded.updated_at
            """,
            (day_str, new_target, new_theme, new_reward, now),
        )
    conn.close()
    if target_minutes is not None:
        update_settings({"daily_focus_target_minutes": str(new_target)})
    return get_daily_plan(day_str)


def _hydrate_task_row(row: sqlite3.Row) -> Dict[str, Any]:
    d = dict(row)
    try:
        plats = json.loads(d.get("platforms") or "[]")
        d["platforms"] = [str(p).strip().lower() for p in plats if str(p).strip()] if isinstance(plats, list) else []
    except Exception:
        d["platforms"] = []
    d["manual_seconds"] = max(0, int(d.get("manual_seconds") or 0))
    d["timer_started_at"] = str(d.get("timer_started_at") or "")
    return d


def list_tasks(day_str: str) -> List[Dict[str, Any]]:
    conn = get_connection()
    rows = conn.execute(
        """
        SELECT * FROM daily_tasks
        WHERE day = ?
        ORDER BY completed ASC, CASE WHEN priority = 'high' THEN 0 ELSE 1 END ASC, id ASC
        """,
        (day_str,),
    ).fetchall()
    conn.close()
    return [_hydrate_task_row(r) for r in rows]


def create_task(
    day_str: str,
    title: str,
    category: str = "study",
    target_minutes: int = 0,
    priority: str = "normal",
    platforms: Optional[List[str]] = None,
) -> Dict[str, Any]:
    now = datetime.now().isoformat(timespec="seconds")
    clean_title = str(title or "").strip()[:220]
    clean_cat = str(category or "study").strip()[:30]
    clean_prio = "high" if str(priority).lower() == "high" else "normal"
    mins = max(0, min(600, int(target_minutes or 0)))
    clean_plats = sorted({str(p).strip().lower() for p in (platforms or []) if str(p).strip()})
    conn = get_connection()
    with conn:
        cur = conn.execute(
            """
            INSERT INTO daily_tasks (
                day, title, category, target_minutes, completed, priority,
                platforms, manual_seconds, timer_started_at, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, 0, ?, ?, 0, '', ?, ?)
            """,
            (day_str, clean_title, clean_cat, mins, clean_prio, json.dumps(clean_plats), now, now),
        )
        tid = int(cur.lastrowid or 0)
        row = conn.execute("SELECT * FROM daily_tasks WHERE id = ?", (tid,)).fetchone()
    conn.close()
    return _hydrate_task_row(row) if row else {}


def update_task(task_id: int, payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    conn = get_connection()
    row = conn.execute("SELECT * FROM daily_tasks WHERE id = ?", (task_id,)).fetchone()
    if not row:
        conn.close()
        return None
    ex = _hydrate_task_row(row)
    now_dt = datetime.now()
    now = now_dt.isoformat(timespec="seconds")
    new_title = str(payload.get("title", ex["title"])).strip()[:220] or ex["title"]
    new_cat = str(payload.get("category", ex["category"])).strip()[:30] or ex["category"]
    new_mins = max(0, min(600, int(payload.get("target_minutes", ex["target_minutes"]) or 0)))
    new_comp = 1 if payload.get("completed", ex["completed"]) else 0
    new_prio = "high" if str(payload.get("priority", ex["priority"])).lower() == "high" else "normal"
    if "platforms" in payload:
        raw_p = payload.get("platforms") or []
        new_plats = sorted({str(p).strip().lower() for p in raw_p if str(p).strip()})
    else:
        new_plats = ex["platforms"]
    new_manual = max(0, int(payload.get("manual_seconds", ex["manual_seconds"]) or 0))
    new_timer = ex["timer_started_at"]
    # If marking completed while timer is running, commit elapsed seconds and stop timer
    if new_comp and new_timer:
        try:
            elapsed = max(0, int((now_dt - datetime.fromisoformat(new_timer)).total_seconds()))
            new_manual += min(elapsed, 14400)
        except Exception:
            pass
        new_timer = ""
    with conn:
        conn.execute(
            """
            UPDATE daily_tasks
            SET title = ?, category = ?, target_minutes = ?, completed = ?, priority = ?,
                platforms = ?, manual_seconds = ?, timer_started_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (new_title, new_cat, new_mins, new_comp, new_prio, json.dumps(new_plats), new_manual, new_timer, now, task_id),
        )
        updated = conn.execute("SELECT * FROM daily_tasks WHERE id = ?", (task_id,)).fetchone()
    conn.close()
    return _hydrate_task_row(updated) if updated else None


def toggle_task_timer(task_id: int) -> Optional[Dict[str, Any]]:
    conn = get_connection()
    row = conn.execute("SELECT * FROM daily_tasks WHERE id = ?", (task_id,)).fetchone()
    if not row:
        conn.close()
        return None
    ex = _hydrate_task_row(row)
    now_dt = datetime.now()
    now_iso = now_dt.isoformat(timespec="seconds")

    with conn:
        if ex["timer_started_at"]:
            # Stop running timer & commit elapsed seconds to manual_seconds
            elapsed = 0
            try:
                elapsed = max(0, int((now_dt - datetime.fromisoformat(ex["timer_started_at"])).total_seconds()))
            except Exception:
                pass
            new_manual = ex["manual_seconds"] + min(elapsed, 28800)
            conn.execute(
                "UPDATE daily_tasks SET manual_seconds = ?, timer_started_at = '', updated_at = ? WHERE id = ?",
                (new_manual, now_iso, task_id),
            )
        else:
            # Stop any other running timer on the same day cleanly first
            others = conn.execute(
                "SELECT * FROM daily_tasks WHERE day = ? AND timer_started_at != '' AND id != ?",
                (ex["day"], task_id),
            ).fetchall()
            for o in others:
                od = _hydrate_task_row(o)
                el = 0
                try:
                    el = max(0, int((now_dt - datetime.fromisoformat(od["timer_started_at"])).total_seconds()))
                except Exception:
                    pass
                conn.execute(
                    "UPDATE daily_tasks SET manual_seconds = ?, timer_started_at = '', updated_at = ? WHERE id = ?",
                    (od["manual_seconds"] + min(el, 28800), now_iso, od["id"]),
                )
            conn.execute(
                "UPDATE daily_tasks SET timer_started_at = ?, completed = 0, updated_at = ? WHERE id = ?",
                (now_iso, now_iso, task_id),
            )
        updated = conn.execute("SELECT * FROM daily_tasks WHERE id = ?", (task_id,)).fetchone()
    conn.close()
    return _hydrate_task_row(updated) if updated else None


def add_task_manual_seconds(task_id: int, delta_seconds: int) -> Optional[Dict[str, Any]]:
    conn = get_connection()
    row = conn.execute("SELECT * FROM daily_tasks WHERE id = ?", (task_id,)).fetchone()
    if not row:
        conn.close()
        return None
    ex = _hydrate_task_row(row)
    now_iso = datetime.now().isoformat(timespec="seconds")
    new_manual = max(0, min(43200, ex["manual_seconds"] + int(delta_seconds)))
    with conn:
        conn.execute(
            "UPDATE daily_tasks SET manual_seconds = ?, updated_at = ? WHERE id = ?",
            (new_manual, now_iso, task_id),
        )
        updated = conn.execute("SELECT * FROM daily_tasks WHERE id = ?", (task_id,)).fetchone()
    conn.close()
    return _hydrate_task_row(updated) if updated else None


def delete_task(task_id: int) -> bool:
    conn = get_connection()
    with conn:
        cur = conn.execute("DELETE FROM daily_tasks WHERE id = ?", (task_id,))
        ok = cur.rowcount > 0
    conn.close()
    return ok


def count_prev_unfinished_tasks(day_str: str) -> int:
    conn = get_connection()
    row = conn.execute(
        """
        SELECT COUNT(*) AS c FROM daily_tasks
        WHERE day < ? AND completed = 0
          AND day = (SELECT MAX(day) FROM daily_tasks WHERE day < ? AND completed = 0)
        """,
        (day_str, day_str),
    ).fetchone()
    conn.close()
    return int(row["c"]) if row else 0


def carry_over_unfinished_tasks(target_day: str) -> int:
    conn = get_connection()
    prev_day_row = conn.execute(
        "SELECT MAX(day) AS d FROM daily_tasks WHERE day < ? AND completed = 0",
        (target_day,),
    ).fetchone()
    if not prev_day_row or not prev_day_row["d"]:
        conn.close()
        return 0
    prev_day = prev_day_row["d"]
    prev_tasks = conn.execute(
        "SELECT * FROM daily_tasks WHERE day = ? AND completed = 0",
        (prev_day,),
    ).fetchall()
    existing_titles = {
        r["title"].strip().lower()
        for r in conn.execute("SELECT title FROM daily_tasks WHERE day = ?", (target_day,)).fetchall()
    }
    now = datetime.now().isoformat(timespec="seconds")
    copied = 0
    with conn:
        for t in prev_tasks:
            if t["title"].strip().lower() in existing_titles:
                continue
            conn.execute(
                """
                INSERT INTO daily_tasks (
                    day, title, category, target_minutes, completed, priority,
                    platforms, manual_seconds, timer_started_at, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, 0, ?, ?, 0, '', ?, ?)
                """,
                (target_day, t["title"], t["category"], t["target_minutes"], t["priority"], t["platforms"] or "[]", now, now),
            )
            copied += 1
    conn.close()
    return copied


# ---------- Focus Shield Temporary Passes (1 / 5 / 10 min) ----------
def _normalize_domain_key(domain: str) -> str:
    d = str(domain or "").strip().lower()
    if d.startswith("app:"):
        return "app:" + d[4:].strip()[:80]
    d = d.replace("https://", "").replace("http://", "").split("/")[0].split(":")[0]
    if d.startswith("www."):
        d = d[4:]
    if d.startswith("m."):
        d = d[2:]
    return d


def grant_shield_pass(domain: str, minutes: int) -> Dict[str, Any]:
    import time as _time

    d = _normalize_domain_key(domain)
    mins = max(1, min(60, int(minutes or 5)))
    now_ts = _time.time()
    expires_at = now_ts + mins * 60
    now_iso = datetime.now().isoformat(timespec="seconds")
    conn = get_connection()
    with conn:
        conn.execute(
            """
            INSERT INTO shield_passes (domain, expires_at, minutes, created_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(domain) DO UPDATE SET
                expires_at=excluded.expires_at,
                minutes=excluded.minutes,
                created_at=excluded.created_at
            """,
            (d, expires_at, mins, now_iso),
        )
    conn.close()
    return {"domain": d, "minutes": mins, "expires_at": expires_at, "remaining_seconds": mins * 60}


def revoke_shield_pass(domain: str) -> bool:
    d = _normalize_domain_key(domain)
    conn = get_connection()
    with conn:
        cur = conn.execute("DELETE FROM shield_passes WHERE domain = ?", (d,))
        ok = cur.rowcount > 0
    conn.close()
    return ok


def get_active_shield_passes() -> Dict[str, Dict[str, Any]]:
    import time as _time

    now_ts = _time.time()
    conn = get_connection()
    with conn:
        conn.execute("DELETE FROM shield_passes WHERE expires_at <= ?", (now_ts,))
    rows = conn.execute("SELECT domain, expires_at, minutes, created_at FROM shield_passes ORDER BY expires_at ASC").fetchall()
    conn.close()
    out: Dict[str, Dict[str, Any]] = {}
    for r in rows:
        rem = max(0, int(round(float(r["expires_at"]) - now_ts)))
        if rem > 0:
            out[r["domain"]] = {
                "domain": r["domain"],
                "expires_at": float(r["expires_at"]),
                "minutes": int(r["minutes"]),
                "remaining_seconds": rem,
            }
    return out


def clear_demo_data() -> Dict[str, int]:
    conn = get_connection()
    with conn:
        ev_del = conn.execute("DELETE FROM events WHERE is_demo = 1").rowcount
        dot_del = conn.execute("DELETE FROM dots WHERE is_demo = 1").rowcount
    conn.close()
    return {"events_deleted": ev_del, "dots_deleted": dot_del}


def has_demo_data() -> bool:
    conn = get_connection()
    c1 = conn.execute("SELECT COUNT(*) AS c FROM events WHERE is_demo = 1").fetchone()["c"]
    c2 = conn.execute("SELECT COUNT(*) AS c FROM dots WHERE is_demo = 1").fetchone()["c"]
    conn.close()
    return (c1 + c2) > 0


def get_topic_overrides(day_str: str) -> Dict[str, Dict[str, str]]:
    conn = get_connection()
    rows = conn.execute(
        "SELECT block_key, title, color FROM topic_overrides WHERE day = ?",
        (day_str,),
    ).fetchall()
    conn.close()
    return {r["block_key"]: {"title": r["title"], "color": r["color"]} for r in rows}


def save_topic_override(day_str: str, block_key: str, title: str, color: str = "") -> None:
    conn = get_connection()
    now = datetime.now().isoformat(timespec="seconds")
    with conn:
        conn.execute(
            """
            INSERT INTO topic_overrides (day, block_key, title, color, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(day, block_key) DO UPDATE SET
                title=excluded.title,
                color=CASE WHEN excluded.color != '' THEN excluded.color ELSE topic_overrides.color END,
                updated_at=excluded.updated_at
            """,
            (day_str, block_key, title.strip(), color.strip(), now),
        )
    conn.close()


def get_ai_story(day_str: str) -> Dict[str, Any]:
    conn = get_connection()
    row = conn.execute(
        "SELECT chapters_json, updated_at FROM ai_chapters WHERE day = ?",
        (day_str,),
    ).fetchone()
    conn.close()
    if not row:
        return {}
    try:
        data = json.loads(row["chapters_json"])
        if isinstance(data, list):
            return {"chapters": data, "attention_topics": [], "narrative": "", "updated_at": row["updated_at"]}
        if isinstance(data, dict):
            data.setdefault("chapters", [])
            data.setdefault("attention_topics", [])
            data.setdefault("narrative", "")
            data["updated_at"] = row["updated_at"]
            return data
        return {}
    except Exception:
        return {}


def save_ai_story(day_str: str, story: Dict[str, Any]) -> None:
    conn = get_connection()
    now = datetime.now().isoformat(timespec="seconds")
    with conn:
        conn.execute(
            """
            INSERT INTO ai_chapters (day, chapters_json, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(day) DO UPDATE SET
                chapters_json=excluded.chapters_json,
                updated_at=excluded.updated_at
            """,
            (day_str, json.dumps(story, ensure_ascii=False), now),
        )
    conn.close()


def get_ai_chapters(day_str: str) -> List[Dict[str, Any]]:
    return get_ai_story(day_str).get("chapters", [])


def save_ai_chapters(day_str: str, chapters: List[Dict[str, Any]]) -> None:
    existing = get_ai_story(day_str)
    existing["chapters"] = chapters
    save_ai_story(day_str, existing)


# ---------- Distraction Parking Lot ("Sonraya Park Et") & Reflections ----------
def list_parking_items(day_str: Optional[str] = None) -> List[Dict[str, Any]]:
    conn = get_connection()
    if day_str:
        rows = conn.execute(
            """
            SELECT * FROM parking_lot
            WHERE day = ? OR (day < ? AND done = 0)
            ORDER BY done ASC, id DESC
            LIMIT 40
            """,
            (day_str, day_str),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM parking_lot ORDER BY done ASC, id DESC LIMIT 40"
        ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def add_parking_item(day_str: str, text: str, source_domain: str = "", source_url: str = "") -> Dict[str, Any]:
    clean = str(text or "").strip()[:280]
    now = datetime.now().isoformat(timespec="seconds")
    conn = get_connection()
    with conn:
        cur = conn.execute(
            """
            INSERT INTO parking_lot (day, text, source_domain, source_url, done, created_at)
            VALUES (?, ?, ?, ?, 0, ?)
            """,
            (day_str, clean, str(source_domain or "").strip()[:80], str(source_url or "").strip()[:400], now),
        )
        pid = int(cur.lastrowid or 0)
        row = conn.execute("SELECT * FROM parking_lot WHERE id = ?", (pid,)).fetchone()
    conn.close()
    return dict(row) if row else {}


def toggle_parking_item(item_id: int, done: Optional[bool] = None) -> Optional[Dict[str, Any]]:
    conn = get_connection()
    row = conn.execute("SELECT * FROM parking_lot WHERE id = ?", (item_id,)).fetchone()
    if not row:
        conn.close()
        return None
    new_done = (1 if done else 0) if done is not None else (0 if row["done"] else 1)
    with conn:
        conn.execute("UPDATE parking_lot SET done = ? WHERE id = ?", (new_done, item_id))
        updated = conn.execute("SELECT * FROM parking_lot WHERE id = ?", (item_id,)).fetchone()
    conn.close()
    return dict(updated) if updated else None


def delete_parking_item(item_id: int) -> bool:
    conn = get_connection()
    with conn:
        cur = conn.execute("DELETE FROM parking_lot WHERE id = ?", (item_id,))
        ok = cur.rowcount > 0
    conn.close()
    return ok


def save_shield_reflection(day_str: str, domain: str, text: str, word_count: int) -> Dict[str, Any]:
    now = datetime.now().isoformat(timespec="seconds")
    conn = get_connection()
    with conn:
        cur = conn.execute(
            """
            INSERT INTO shield_reflections (day, domain, word_count, text, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (day_str, str(domain or "").strip()[:80], int(word_count or 0), str(text or "").strip()[:3000], now),
        )
        rid = int(cur.lastrowid or 0)
    conn.close()
    return {"id": rid, "day": day_str, "domain": domain, "word_count": word_count}
