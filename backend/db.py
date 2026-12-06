import json
import os
import sqlite3
from datetime import datetime, date
from pathlib import Path
from typing import Any, Dict, List, Optional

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

DEFAULT_SETTINGS = {
    "poll_interval_sec": "5",
    "idle_threshold_sec": "120",
    "collector_paused": "false",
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

            CREATE TABLE IF NOT EXISTS daily_reflections (
                day TEXT PRIMARY KEY,
                intention TEXT DEFAULT '',
                reflection TEXT DEFAULT '',
                ai_analysis TEXT DEFAULT '',
                updated_at TEXT NOT NULL
            );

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
    conn.close()


def get_all_settings() -> Dict[str, Any]:
    conn = get_connection()
    rows = conn.execute("SELECT key, value FROM settings").fetchall()
    conn.close()
    raw = {r["key"]: r["value"] for r in rows}
    parsed: Dict[str, Any] = {}
    for k, default_v in DEFAULT_SETTINGS.items():
        val = raw.get(k, default_v)
        if k in ("privacy_apps", "privacy_domains", "custom_focus_keywords", "custom_drift_keywords"):
            try:
                parsed[k] = json.loads(val)
            except Exception:
                parsed[k] = []
        elif k in ("poll_interval_sec", "idle_threshold_sec"):
            try:
                parsed[k] = int(val)
            except Exception:
                parsed[k] = int(default_v)
        elif k == "collector_paused":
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
                title, summary, recall_note, source_url, source_app, source_type,
                tags, day, duration_seconds, candidate_key, created_at, updated_at, is_demo
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                payload["title"].strip(),
                payload.get("summary", "").strip(),
                payload.get("recall_note", "").strip(),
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
            SET title = ?, summary = ?, recall_note = ?, tags = ?, source_type = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                payload.get("title", existing["title"]).strip(),
                payload.get("summary", existing["summary"]).strip(),
                payload.get("recall_note", existing["recall_note"]).strip(),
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
        cur = conn.execute("DELETE FROM dots WHERE id = ?", (dot_id,))
        deleted = cur.rowcount > 0
    conn.close()
    return deleted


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


def get_graph_data() -> Dict[str, Any]:
    dots = list_dots()
    conn = get_connection()
    explicit_links = [
        dict(r) for r in conn.execute("SELECT * FROM dot_links").fetchall()
    ]
    conn.close()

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

    # Auto-link dots sharing meaningful tags
    for i in range(len(dots)):
        tags_i = set(dots[i].get("tags") or [])
        if not tags_i:
            continue
        for j in range(i + 1, len(dots)):
            tags_j = set(dots[j].get("tags") or [])
            shared = sorted(tags_i.intersection(tags_j))
            if shared:
                pair = (min(dots[i]["id"], dots[j]["id"]), max(dots[i]["id"], dots[j]["id"]))
                if pair not in seen_pairs:
                    seen_pairs.add(pair)
                    links.append(
                        {
                            "source": pair[0],
                            "target": pair[1],
                            "reason": "Ortak kavram: #" + ", #".join(shared[:2]),
                            "type": "tag",
                        }
                    )

    # Tag stats
    tag_counts: Dict[str, int] = {}
    for d in dots:
        for t in d.get("tags") or []:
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
