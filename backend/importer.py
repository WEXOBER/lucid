import glob
import json
import os
import re
import shutil
import sqlite3
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlparse, parse_qs

from . import db
from .collector import sanitize_url_and_domain

# Chrome stores timestamps as microseconds since 1601-01-01 00:00:00 UTC
CHROME_EPOCH_OFFSET_SEC = 11644473600
# macOS Core Data / knowledgeC stores timestamps as seconds since 2001-01-01 00:00:00 UTC
APPLE_EPOCH_OFFSET_SEC = 978307200

BUNDLE_ID_MAP = {
    "com.google.Chrome": "Google Chrome",
    "com.google.Chrome.canary": "Google Chrome Canary",
    "com.apple.Safari": "Safari",
    "company.thebrowser.Browser": "Arc",
    "com.brave.Browser": "Brave Browser",
    "com.microsoft.VSCode": "Visual Studio Code",
    "com.todesktop.230313mzl4w4u92": "Cursor",
    "com.apple.dt.Xcode": "Xcode",
    "com.apple.Terminal": "Terminal",
    "com.googlecode.iterm2": "iTerm2",
    "dev.warp.Warp-Stable": "Warp",
    "md.obsidian": "Obsidian",
    "notion.id": "Notion",
    "com.spotify.client": "Spotify",
    "com.apple.Music": "Apple Music",
    "com.tinyspeck.slackmacgap": "Slack",
    "net.whatsapp.WhatsApp": "WhatsApp",
    "ru.keepcoder.Telegram": "Telegram",
    "com.hnc.Discord": "Discord",
    "com.apple.MobileSMS": "Messages",
    "com.apple.mail": "Mail",
    "com.figma.Desktop": "Figma",
    "com.linear": "Linear",
    "com.apple.Preview": "Preview",
    "com.apple.finder": "Finder",
    "com.apple.Notes": "Notes",
    "us.zoom.xos": "Zoom",
    "com.ankiweb.dtop": "Anki",
    "com.jetbrains.pycharm": "PyCharm",
    "com.jetbrains.intellij": "IntelliJ IDEA",
}

CHROME_BUNDLE_IDS = {
    "com.google.Chrome",
    "com.google.Chrome.canary",
}


def _bundle_to_name(bundle_id: str) -> str:
    if not bundle_id:
        return "Bilinmeyen Uygulama"
    if bundle_id in BUNDLE_ID_MAP:
        return BUNDLE_ID_MAP[bundle_id]
    # Clean fallback from reverse-DNS bundle ID
    tail = bundle_id.split(".")[-1]
    return tail.replace("-", " ").replace("_", " ").strip() or bundle_id


def _copy_sqlite_to_temp(src_path: Path) -> Tuple[Optional[Path], Optional[str]]:
    if not src_path.exists():
        return None, f"Dosya bulunamadı: {src_path}"
    tmp_dir = Path(tempfile.mkdtemp(prefix="lucid_import_"))
    dst = tmp_dir / src_path.name
    try:
        shutil.copy2(str(src_path), str(dst))
        # Also copy WAL/SHM if present so SQLite sees latest committed rows
        for suffix in ("-wal", "-shm"):
            side = Path(str(src_path) + suffix)
            if side.exists():
                try:
                    shutil.copy2(str(side), str(dst) + suffix)
                except Exception:
                    pass
        return dst, None
    except PermissionError:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        return None, "PERMISSION_DENIED"
    except Exception as exc:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        return None, str(exc)


def find_chrome_history_files() -> Tuple[List[Path], bool]:
    """Returns (history_paths, permission_denied)."""
    home = Path.home()
    chrome_root = home / "Library/Application Support/Google/Chrome"
    found: List[Path] = []
    try:
        if chrome_root.is_dir():
            for child in sorted(chrome_root.iterdir()):
                try:
                    cand = child / "History"
                    if child.is_dir() and cand.is_file():
                        found.append(cand)
                except PermissionError:
                    return [], True
    except PermissionError:
        return [], True
    return found, False


def get_knowledgec_path() -> Path:
    return Path.home() / "Library/Application Support/Knowledge/knowledgeC.db"


def get_callhistory_path() -> Path:
    return Path.home() / "Library/Application Support/CallHistoryDB/CallHistory.storedata"


def get_import_sources_status() -> Dict[str, Any]:
    chrome_files, chrome_perm_denied = find_chrome_history_files()
    kc_path = get_knowledgec_path()
    kc_exists = False
    kc_readable = False
    try:
        kc_exists = kc_path.exists()
        if kc_exists:
            with open(kc_path, "rb") as f:
                f.read(16)
            kc_readable = True
    except PermissionError:
        kc_exists = True
        kc_readable = False
    except Exception:
        pass

    ch_path = get_callhistory_path()
    ch_exists = False
    ch_readable = False
    try:
        ch_exists = ch_path.exists()
        if ch_exists:
            with open(ch_path, "rb") as f:
                f.read(16)
            ch_readable = True
    except PermissionError:
        ch_exists = True
        ch_readable = False
    except Exception:
        pass

    return {
        "chrome": {
            "available": len(chrome_files) > 0,
            "permission_denied": chrome_perm_denied,
            "profiles_count": len(chrome_files),
            "profiles": [p.parent.name for p in chrome_files],
            "imported_days": len(db.get_days_with_source("chrome_history")),
        },
        "knowledgec": {
            "exists": kc_exists,
            "readable": kc_readable,
            "path": str(kc_path),
            "imported_days": len(db.get_days_with_source("macos_knowledgec")),
        },
        "callhistory": {
            "exists": ch_exists,
            "readable": ch_readable,
            "path": str(ch_path),
            "imported_days": len(db.get_days_with_source("facetime_callhistory")),
        },
        "youtube_takeout": {
            "imported_days": len(db.get_days_with_source("youtube_takeout")),
        },
    }


def import_chrome_history(
    days: int = 14,
    history_paths: Optional[List[Path]] = None,
) -> Dict[str, Any]:
    days = max(1, min(90, int(days)))
    if history_paths is not None:
        paths, perm_denied = history_paths, False
    else:
        paths, perm_denied = find_chrome_history_files()

    if perm_denied:
        return {
            "ok": False,
            "permission_denied": True,
            "error": (
                "macOS, Terminal'in Chrome klasörünü okumasına izin vermedi. "
                "Sistem Ayarları → Gizlilik ve Güvenlik → Tam Disk Erişimi altından Terminal'i aç, "
                "Terminal'i Cmd+Q ile kapatıp yeniden aç ve ./start.sh çalıştır."
            ),
        }
    if not paths:
        return {
            "ok": False,
            "error": "Google Chrome geçmiş dosyası bulunamadı (~/Library/Application Support/Google/Chrome/*/History).",
        }

    settings = db.get_all_settings()
    privacy_domains = [d.lower() for d in settings.get("privacy_domains", [])]

    now = datetime.now()
    cutoff_dt = (now - timedelta(days=days)).replace(hour=0, minute=0, second=0, microsecond=0)
    min_day = cutoff_dt.date().isoformat()
    cutoff_unix = cutoff_dt.timestamp()
    cutoff_chrome_us = int((cutoff_unix + CHROME_EPOCH_OFFSET_SEC) * 1_000_000)

    raw_visits: List[Tuple[float, str, str, int]] = []
    errors: List[str] = []

    for hpath in paths:
        tmp_db, err = _copy_sqlite_to_temp(hpath)
        if err or not tmp_db:
            errors.append(f"{hpath.parent.name}: {err}")
            continue
        try:
            # Open our private temp copy normally (avoids SQLite WAL ?mode=ro OperationalError)
            conn = sqlite3.connect(str(tmp_db))
            cur = conn.cursor()
            cols = {r[1] for r in cur.execute("PRAGMA table_info(visits)").fetchall()}
            dur_col = "v.visit_duration" if "visit_duration" in cols else "0"
            rows = cur.execute(
                f"""
                SELECT v.visit_time, u.url, u.title, {dur_col}
                FROM visits v
                JOIN urls u ON v.url = u.id
                WHERE v.visit_time >= ?
                ORDER BY v.visit_time ASC
                """,
                (cutoff_chrome_us,),
            ).fetchall()
            conn.close()

            for visit_time_us, raw_url, title, dur_us in rows:
                if not raw_url or not (raw_url.startswith("http://") or raw_url.startswith("https://")):
                    continue
                unix_ts = (visit_time_us / 1_000_000.0) - CHROME_EPOCH_OFFSET_SEC
                if unix_ts < cutoff_unix or unix_ts > now.timestamp() + 300:
                    continue
                dur_sec = int((dur_us or 0) // 1_000_000)
                raw_visits.append((unix_ts, raw_url, title or "", dur_sec))
        except Exception as exc:
            errors.append(f"{hpath.parent.name}: {exc}")
        finally:
            shutil.rmtree(tmp_db.parent, ignore_errors=True)

    if not raw_visits and errors:
        return {
            "ok": False,
            "error": "Chrome geçmişi okunurken hata oluştu: " + " | ".join(errors),
        }

    raw_visits.sort(key=lambda x: x[0])

    events: List[Dict[str, Any]] = []
    days_touched = set()
    skipped_private = 0

    for idx, (unix_ts, raw_url, title, dur_sec) in enumerate(raw_visits):
        clean_url, domain = sanitize_url_and_domain(raw_url)
        if not domain or domain in ("127.0.0.1:4789", "localhost:4789", "localhost", "127.0.0.1"):
            continue

        if any(pd in domain for pd in privacy_domains):
            skipped_private += 1
            continue

        # Chrome's visit_duration counts open background tab lifetime too!
        # Clamp against gap to the next Chrome visit so parallel background tabs never inflate hours.
        is_yt_watch = ("youtube.com" in domain and "/watch" in clean_url) or "youtu.be" in domain
        is_yt_short = "youtube.com" in domain and "/shorts/" in clean_url
        gap = int(raw_visits[idx + 1][0] - unix_ts) if idx + 1 < len(raw_visits) else 0

        if is_yt_short:
            raw_est = dur_sec if dur_sec > 0 else (gap if 5 <= gap <= 120 else 35)
            est_dur = max(10, min(raw_est, gap if gap >= 10 else 60, 90))
        elif is_yt_watch:
            if dur_sec > 0:
                # Allow YouTube to stay active up to gap (or 25 min if last visit before idle)
                bound = min(gap, 2400) if 15 <= gap <= 2400 else 1500
                est_dur = max(15, min(dur_sec, bound))
            else:
                if 15 <= gap <= 2400:
                    est_dur = gap
                elif gap > 2400:
                    est_dur = 600
                else:
                    est_dur = 180
        else:
            if 5 <= gap <= 600:
                est_dur = min(dur_sec, gap) if dur_sec > 0 else min(gap, 180)
                est_dur = max(10, est_dur)
            elif gap > 600:
                est_dur = min(dur_sec, 300) if dur_sec > 0 else 60
                est_dur = max(15, est_dur)
            else:
                est_dur = max(10, min(dur_sec, 60)) if dur_sec > 0 else 25

        dt = datetime.fromtimestamp(unix_ts)
        day_str = dt.date().isoformat()
        days_touched.add(day_str)

        events.append(
            {
                "timestamp": dt.isoformat(timespec="seconds"),
                "day": day_str,
                "app_name": "Google Chrome",
                "window_title": (title or domain)[:240],
                "url": clean_url[:400],
                "domain": domain[:120],
                "page_title": (title or domain)[:240],
                "media_title": "",
                "media_artist": "",
                "media_app": "",
                "idle_seconds": 0,
                "duration_seconds": est_dur,
            }
        )

    inserted = db.replace_imported_events("chrome_history", min_day, events)
    return {
        "ok": True,
        "source": "chrome_history",
        "events_imported": inserted,
        "days_count": len(days_touched),
        "days": sorted(days_touched, reverse=True),
        "skipped_private": skipped_private,
    }


def import_macos_knowledgec(
    days: int = 14,
    db_path: Optional[Path] = None,
    skip_chrome_when_history_present: bool = True,
) -> Dict[str, Any]:
    days = max(1, min(60, int(days)))
    kc_path = db_path if db_path is not None else get_knowledgec_path()

    tmp_db, err = _copy_sqlite_to_temp(kc_path)
    if err == "PERMISSION_DENIED":
        return {
            "ok": False,
            "permission_denied": True,
            "error": (
                "macOS knowledgeC.db okunamadı (Tam Disk Erişimi gerekli). "
                "Sistem Ayarları → Gizlilik ve Güvenlik → Tam Disk Erişimi bölümünden Terminal uygulamasını aktif edip Lucid'i yeniden başlat."
            ),
        }
    if err or not tmp_db:
        return {"ok": False, "error": err or "knowledgeC.db açılamadı."}

    settings = db.get_all_settings()
    privacy_apps = [a.lower() for a in settings.get("privacy_apps", [])]
    chrome_days = db.get_days_with_source("chrome_history") if skip_chrome_when_history_present else set()

    now = datetime.now()
    cutoff_dt = (now - timedelta(days=days)).replace(hour=0, minute=0, second=0, microsecond=0)
    min_day = cutoff_dt.date().isoformat()
    cutoff_apple = cutoff_dt.timestamp() - APPLE_EPOCH_OFFSET_SEC

    events: List[Dict[str, Any]] = []
    days_touched = set()

    try:
        conn = sqlite3.connect(str(tmp_db))
        cur = conn.cursor()
        rows = cur.execute(
            """
            SELECT ZVALUESTRING, ZSTARTDATE, ZENDDATE
            FROM ZOBJECT
            WHERE ZSTREAMNAME = '/app/usage'
              AND ZVALUESTRING IS NOT NULL
              AND ZSTARTDATE >= ?
            ORDER BY ZSTARTDATE ASC
            """,
            (cutoff_apple,),
        ).fetchall()
        if not rows:
            rows = cur.execute(
                """
                SELECT ZVALUESTRING, ZSTARTDATE, ZENDDATE
                FROM ZOBJECT
                WHERE ZSTREAMNAME = '/app/inFocus'
                  AND ZVALUESTRING IS NOT NULL
                  AND ZSTARTDATE >= ?
                ORDER BY ZSTARTDATE ASC
                """,
                (cutoff_apple,),
            ).fetchall()
        conn.close()

        for bundle_id, start_apple, end_apple in rows:
            if not bundle_id or start_apple is None or end_apple is None:
                continue
            start_unix = float(start_apple) + APPLE_EPOCH_OFFSET_SEC
            end_unix = float(end_apple) + APPLE_EPOCH_OFFSET_SEC
            dur = int(end_unix - start_unix)
            if dur < 5 or dur > 14400:
                continue

            dt = datetime.fromtimestamp(start_unix)
            day_str = dt.date().isoformat()

            # Avoid double-counting Chrome if detailed Chrome History already covers this day
            if bundle_id in CHROME_BUNDLE_IDS and day_str in chrome_days:
                continue

            app_name = _bundle_to_name(bundle_id)
            if app_name.lower() in privacy_apps:
                app_name = "Özel / Maskelenmiş"

            days_touched.add(day_str)
            events.append(
                {
                    "timestamp": dt.isoformat(timespec="seconds"),
                    "day": day_str,
                    "app_name": app_name,
                    "window_title": f"{app_name} (macOS geçmişi)",
                    "url": "",
                    "domain": "",
                    "page_title": "",
                    "media_title": "",
                    "media_artist": "",
                    "media_app": "",
                    "idle_seconds": 0,
                    "duration_seconds": dur,
                }
            )
    except Exception as exc:
        return {"ok": False, "error": f"knowledgeC okuma hatası: {exc}"}
    finally:
        shutil.rmtree(tmp_db.parent, ignore_errors=True)

    inserted = db.replace_imported_events("macos_knowledgec", min_day, events)
    return {
        "ok": True,
        "source": "macos_knowledgec",
        "events_imported": inserted,
        "days_count": len(days_touched),
        "days": sorted(days_touched, reverse=True),
    }


def _parse_iso_to_local_dt(ts_str: str) -> Optional[datetime]:
    if not ts_str:
        return None
    s = ts_str.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is not None:
            return dt.astimezone().replace(tzinfo=None)
        return dt
    except Exception:
        return None


def import_youtube_takeout(raw_json_text: str, days: int = 30) -> Dict[str, Any]:
    """Imports Google Takeout YouTube watch-history.json (covers Mac + iPhone + TV).
    Avoids duplicating videos already present in Chrome History within +/- 3 minutes.
    """
    days = max(1, min(365, int(days)))
    try:
        items = json.loads(raw_json_text)
    except Exception as exc:
        return {"ok": False, "error": f"JSON okunamadı (Google Takeout watch-history.json olmalı): {exc}"}

    if not isinstance(items, list):
        return {"ok": False, "error": "Geçersiz Takeout formatı: liste bekleniyordu."}

    now = datetime.now()
    cutoff_dt = (now - timedelta(days=days)).replace(hour=0, minute=0, second=0, microsecond=0)
    min_day = cutoff_dt.date().isoformat()

    # Load existing Chrome YouTube timestamps to skip duplicates
    conn = db.get_connection()
    existing_yt_rows = conn.execute(
        """
        SELECT timestamp, url FROM events
        WHERE source IN ('chrome_history', 'live')
          AND day >= ?
          AND domain LIKE '%youtube%'
        """,
        (min_day,),
    ).fetchall()
    conn.close()

    existing_yt_times: Dict[str, List[float]] = {}
    for r in existing_yt_rows:
        try:
            t_sec = datetime.fromisoformat(r["timestamp"]).timestamp()
            existing_yt_times.setdefault(r["url"], []).append(t_sec)
        except Exception:
            pass

    parsed: List[Tuple[datetime, str, str, str]] = []
    for entry in items:
        if not isinstance(entry, dict):
            continue
        url = entry.get("titleUrl") or ""
        if not url or ("youtube.com" not in url and "youtu.be" not in url):
            continue
        dt = _parse_iso_to_local_dt(entry.get("time") or "")
        if not dt or dt < cutoff_dt or dt > now + timedelta(minutes=5):
            continue
        raw_title = (entry.get("title") or "").strip()
        for prefix in ("Watched ", "İzlendi: ", "İzlediniz: ", "Watched a video that has been removed"):
            if raw_title.startswith(prefix):
                raw_title = raw_title[len(prefix):].strip()
        if not raw_title or raw_title.startswith("http"):
            continue
        channel = ""
        subs = entry.get("subtitles") or []
        if isinstance(subs, list) and subs and isinstance(subs[0], dict):
            channel = (subs[0].get("name") or "").strip()
        clean_url, _ = sanitize_url_and_domain(url)
        display_title = f"{raw_title} — {channel}" if channel and channel.lower() not in raw_title.lower() else raw_title
        parsed.append((dt, clean_url, display_title, channel))

    # Chronological order so gap estimation works accurately
    parsed.sort(key=lambda x: x[0])

    events: List[Dict[str, Any]] = []
    days_touched = set()
    skipped_dupes = 0

    for idx, (dt, clean_url, display_title, channel) in enumerate(parsed):
        t_sec = dt.timestamp()
        # Deduplicate against Chrome History / Live tracking
        if clean_url in existing_yt_times:
            if any(abs(t_sec - et) <= 180 for et in existing_yt_times[clean_url]):
                skipped_dupes += 1
                continue

        is_short = "/shorts/" in clean_url
        next_gap = int((parsed[idx + 1][0] - dt).total_seconds()) if idx + 1 < len(parsed) else 0
        if is_short:
            est_dur = max(15, min(next_gap, 75)) if 5 <= next_gap <= 150 else 40
        else:
            if 20 <= next_gap <= 2400:
                est_dur = min(next_gap, 2100)
            elif next_gap > 2400:
                est_dur = 480
            else:
                est_dur = 360

        day_str = dt.date().isoformat()
        days_touched.add(day_str)
        events.append(
            {
                "timestamp": dt.isoformat(timespec="seconds"),
                "day": day_str,
                "app_name": "YouTube (Takeout)",
                "window_title": display_title[:240],
                "url": clean_url[:400],
                "domain": "youtube.com",
                "page_title": display_title[:240],
                "media_title": "",
                "media_artist": "",
                "media_app": "",
                "idle_seconds": 0,
                "duration_seconds": est_dur,
            }
        )

    inserted = db.replace_imported_events("youtube_takeout", min_day, events)
    return {
        "ok": True,
        "source": "youtube_takeout",
        "events_imported": inserted,
        "days_count": len(days_touched),
        "days": sorted(days_touched, reverse=True),
        "skipped_dupes": skipped_dupes,
    }


def _normalize_phone(raw: str) -> str:
    digits = re.sub(r"\D+", "", str(raw or ""))
    if len(digits) >= 10:
        return digits[-10:]
    return digits


def _load_macos_contacts_map() -> Dict[str, str]:
    """Reads macOS Contacts (AddressBook-v22.abcddb) safely via temporary copies to map
    phone numbers (last 10 digits) and emails to human contact names (e.g. 'Abim').
    100% local, never modifies original AddressBook files.
    """
    home = Path.home()
    candidates: List[Path] = []
    ab_root = home / "Library/Application Support/AddressBook"
    for pat in (
        str(ab_root / "AddressBook-v22.abcddb"),
        str(ab_root / "Sources/*/AddressBook-v22.abcddb"),
    ):
        for p in glob.glob(pat):
            path = Path(p)
            if path.is_file():
                candidates.append(path)

    contact_map: Dict[str, str] = {}
    for db_file in candidates:
        tmp_db, err = _copy_sqlite_to_temp(db_file)
        if err or not tmp_db:
            continue
        try:
            conn = sqlite3.connect(str(tmp_db))
            cur = conn.cursor()
            tables = {r[0] for r in cur.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
            if "ZABCDRECORD" not in tables:
                conn.close()
                continue

            rec_cols = {r[1] for r in cur.execute("PRAGMA table_info(ZABCDRECORD)").fetchall()}
            first_c = "ZFIRSTNAME" if "ZFIRSTNAME" in rec_cols else "''"
            last_c = "ZLASTNAME" if "ZLASTNAME" in rec_cols else "''"
            nick_c = "ZNICKNAME" if "ZNICKNAME" in rec_cols else "''"
            org_c = "ZORGANIZATION" if "ZORGANIZATION" in rec_cols else "''"

            names_by_pk: Dict[int, str] = {}
            for pk, fn, ln, nick, org in cur.execute(
                f"SELECT Z_PK, {first_c}, {last_c}, {nick_c}, {org_c} FROM ZABCDRECORD"
            ).fetchall():
                full = " ".join(x.strip() for x in (fn or "", ln or "") if x and x.strip())
                label = (nick or "").strip() or full or (org or "").strip()
                if label:
                    names_by_pk[int(pk)] = label

            if "ZABCDPHONENUMBER" in tables:
                for owner, num in cur.execute("SELECT ZOWNER, ZFULLNUMBER FROM ZABCDPHONENUMBER").fetchall():
                    if owner in names_by_pk and num:
                        norm = _normalize_phone(num)
                        if len(norm) >= 7:
                            contact_map[norm] = names_by_pk[owner]

            if "ZABCDEMAILADDRESS" in tables:
                for owner, addr in cur.execute("SELECT ZOWNER, ZADDRESS FROM ZABCDEMAILADDRESS").fetchall():
                    if owner in names_by_pk and addr:
                        contact_map[str(addr).strip().lower()] = names_by_pk[owner]
            conn.close()
        except Exception:
            pass
        finally:
            shutil.rmtree(tmp_db.parent, ignore_errors=True)
    return contact_map


def _resolve_contact_name(raw_addr: Any, zname: Any, contacts_map: Dict[str, str]) -> str:
    if zname and str(zname).strip():
        return str(zname).strip()
    if raw_addr is None:
        return ""
    if isinstance(raw_addr, bytes):
        addr_str = raw_addr.decode("utf-8", errors="ignore").strip()
    else:
        addr_str = str(raw_addr).strip()
    if not addr_str:
        return ""
    low = addr_str.lower()
    if low in contacts_map:
        return contacts_map[low]
    norm = _normalize_phone(addr_str)
    if norm and norm in contacts_map:
        return contacts_map[norm]
    # Also try last 9 digits for international/local prefix variations
    if len(norm) >= 9:
        for k, v in contacts_map.items():
            if k.endswith(norm[-9:]):
                return v
    return ""


def import_facetime_call_history(
    days: int = 30,
    db_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """Reads exact FaceTime, Phone & WhatsApp/CallKit call durations + resolved macOS Contact Names
    directly from macOS CallHistory.storedata + AddressBook!
    """
    days = max(1, min(180, int(days)))
    src_path = db_path if db_path is not None else get_callhistory_path()

    tmp_db, err = _copy_sqlite_to_temp(src_path)
    if err == "PERMISSION_DENIED":
        return {
            "ok": False,
            "permission_denied": True,
            "error": (
                "macOS CallHistory.storedata okunamadı (Tam Disk Erişimi gerekli). "
                "Sistem Ayarları → Gizlilik ve Güvenlik → Tam Disk Erişimi bölümünden Terminal'i aktif edip Lucid'i yeniden başlat."
            ),
        }
    if err or not tmp_db:
        return {"ok": False, "error": err or "CallHistory.storedata açılamadı."}

    contacts_map = _load_macos_contacts_map()
    now = datetime.now()
    cutoff_dt = (now - timedelta(days=days)).replace(hour=0, minute=0, second=0, microsecond=0)
    min_day = cutoff_dt.date().isoformat()
    cutoff_apple = cutoff_dt.timestamp() - APPLE_EPOCH_OFFSET_SEC

    events: List[Dict[str, Any]] = []
    days_touched = set()

    try:
        conn = sqlite3.connect(str(tmp_db))
        cur = conn.cursor()
        tables = {r[0] for r in cur.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
        cols = {r[1] for r in cur.execute("PRAGMA table_info(ZCALLRECORD)").fetchall()}
        if "ZDATE" not in cols or "ZDURATION" not in cols:
            conn.close()
            return {"ok": False, "error": "CallHistory.storedata içinde ZCALLRECORD/ZDATE tablosu bulunamadı."}

        prov_col = "ZSERVICE_PROVIDER" if "ZSERVICE_PROVIDER" in cols else "''"
        type_col = "ZCALLTYPE" if "ZCALLTYPE" in cols else "0"
        orig_col = "ZORIGINATED" if "ZORIGINATED" in cols else "0"
        addr_col = "ZADDRESS" if "ZADDRESS" in cols else "''"
        name_col = "ZNAME" if "ZNAME" in cols else "''"
        pk_col = "Z_PK" if "Z_PK" in cols else "0"

        # On newer macOS, remote participant handles may also live in ZHANDLE join table
        handles_by_call: Dict[int, List[str]] = {}
        if "ZHANDLE" in tables:
            handle_ent = None
            if "Z_PRIMARYKEY" in tables:
                try:
                    for ent_id, ent_name in cur.execute("SELECT Z_ENT, Z_NAME FROM Z_PRIMARYKEY").fetchall():
                        if str(ent_name or "").lower() == "handle":
                            handle_ent = int(ent_id)
                except Exception:
                    pass
            join_tables = [t for t in tables if "REMOTEPARTICIPANTHANDLES" in t.upper()]
            for jt in join_tables:
                try:
                    jcols = [r[1] for r in cur.execute(f"PRAGMA table_info({jt})").fetchall()]
                    if len(jcols) >= 2:
                        c_col, h_col = jcols[0], jcols[1]
                        if handle_ent is not None:
                            h_prefix = f"Z_{handle_ent}"
                            if jcols[0].startswith(h_prefix) and not jcols[1].startswith(h_prefix):
                                h_col, c_col = jcols[0], jcols[1]
                        for cid, hval in cur.execute(
                            f"SELECT j.{c_col}, h.ZVALUE FROM {jt} j JOIN ZHANDLE h ON j.{h_col} = h.Z_PK"
                        ).fetchall():
                            if hval:
                                handles_by_call.setdefault(int(cid), []).append(str(hval))
                except Exception:
                    pass

        rows = cur.execute(
            f"""
            SELECT {pk_col}, ZDATE, ZDURATION, {prov_col}, {type_col}, {orig_col}, {addr_col}, {name_col}
            FROM ZCALLRECORD
            WHERE ZDATE >= ? AND ZDURATION >= 10
            ORDER BY ZDATE ASC
            """,
            (cutoff_apple,),
        ).fetchall()
        conn.close()

        for zpk, zdate, zdur, provider, call_type, originated, zaddr, zname in rows:
            if zdate is None or zdur is None:
                continue
            dur = int(round(float(zdur)))
            if dur < 10 or dur > 43200:
                continue
            start_unix = float(zdate) + APPLE_EPOCH_OFFSET_SEC
            if start_unix > now.timestamp() + 300:
                continue

            dt = datetime.fromtimestamp(start_unix)
            day_str = dt.date().isoformat()
            days_touched.add(day_str)

            # Resolve contact name from ZNAME, ZADDRESS, or ZHANDLE join table
            contact_name = _resolve_contact_name(zaddr, zname, contacts_map)
            if not contact_name and int(zpk or 0) in handles_by_call:
                for hv in handles_by_call[int(zpk)]:
                    contact_name = _resolve_contact_name(hv, "", contacts_map)
                    if contact_name:
                        break
            who_suffix = f" — {contact_name}" if contact_name else ""

            prov_low = str(provider or "").lower()
            ctype = int(call_type or 0)
            direction = "Giden" if int(originated or 0) == 1 else "Gelen"

            if "whatsapp" in prov_low:
                app_name = "WhatsApp"
                title = f"WhatsApp Görüşmesi{who_suffix} ({direction})"
            elif "telephony" in prov_low or ctype == 1:
                app_name = "Telefon"
                title = f"Telefon Görüşmesi{who_suffix} ({direction})"
            elif "facetime" in prov_low or ctype in (8, 16):
                app_name = "FaceTime"
                kind_str = "Görüntülü" if (ctype & 8) else ("Sesli" if (ctype & 16) else "")
                title = f"FaceTime {kind_str}{who_suffix} ({direction})".replace("  ", " ")
            else:
                app_name = "Telefon"
                title = f"Görüşme{who_suffix} ({direction})"

            events.append(
                {
                    "timestamp": dt.isoformat(timespec="seconds"),
                    "day": day_str,
                    "app_name": app_name,
                    "window_title": title[:200],
                    "url": "",
                    "domain": "",
                    "page_title": "",
                    "media_title": "",
                    "media_artist": "",
                    "media_app": "",
                    "idle_seconds": 0,
                    "duration_seconds": dur,
                }
            )
    except Exception as exc:
        return {"ok": False, "error": f"CallHistory okuma hatası: {exc}"}
    finally:
        shutil.rmtree(tmp_db.parent, ignore_errors=True)

    inserted = db.replace_imported_events("facetime_callhistory", min_day, events)
    return {
        "ok": True,
        "source": "facetime_callhistory",
        "events_imported": inserted,
        "days_count": len(days_touched),
        "days": sorted(days_touched, reverse=True),
        "contacts_loaded": len(contacts_map),
    }
