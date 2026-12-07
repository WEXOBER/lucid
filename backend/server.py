import json
import mimetypes
import os
import re
import signal
import sys
import threading
import time
from datetime import date, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, Tuple
from urllib.parse import parse_qs, urlparse

from . import analyzer, db, demo_data, importer
from .collector import PassiveCollector

WEB_DIR = Path(__file__).resolve().parent.parent / "web"
HOST = "127.0.0.1"
PORT = int(os.environ.get("LUCID_PORT", "4789"))

collector = PassiveCollector()


class GraphAutoBuilder:
    """Silent background Second Brain builder: automatically extracts & connects
    Knowledge Dots chronologically across the last 14 days on startup, and keeps
    absorbing new learning/research consumption continuously in the background.
    """

    def __init__(self) -> None:
        self._stop_event = threading.Event()
        self._wake_event = threading.Event()
        self._thread: Any = None
        self._lock = threading.Lock()
        self._state: Dict[str, Any] = {
            "running": False,
            "current_day": "",
            "synced_days": 0,
            "total_days": 0,
            "last_synced_at": "",
            "last_error": "",
            "message": "Hazır",
        }

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._loop, name="LucidGraphAutoBuilder", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        self._wake_event.set()

    def trigger(self, force: bool = False) -> None:
        if force:
            db.clear_graph_sync_days()
        self._wake_event.set()

    def get_status(self) -> Dict[str, Any]:
        with self._lock:
            return dict(self._state)

    def _set_state(self, **kwargs: Any) -> None:
        with self._lock:
            self._state.update(kwargs)

    def _sync_once(self) -> None:
        settings = db.get_all_settings()
        provider = (settings.get("ai_provider") or "none").strip().lower()
        api_key = (settings.get("ai_api_key") or "").strip()
        if provider == "none" or (provider != "ollama" and not api_key):
            self._set_state(running=False, current_day="", message="AI bağlı değil (Ayarlar)")
            return

        avail = db.get_available_days()[:14]
        if not avail:
            self._set_state(running=False, current_day="", synced_days=0, total_days=0, message="Henüz veri yok")
            return

        # Chronological oldest -> newest so recurring topics accumulate naturally
        ordered_days = list(reversed(avail))
        today_str = date.today().isoformat()
        synced_map = db.get_graph_sync_days()

        pending_days = []
        for d in ordered_days:
            ev_cnt = db.get_day_event_count(d)
            if ev_cnt == 0:
                continue
            prev = synced_map.get(d)
            if not prev:
                pending_days.append(d)
            elif d == today_str and (ev_cnt - int(prev.get("event_count") or 0)) >= 20:
                pending_days.append(d)
            elif (ev_cnt - int(prev.get("event_count") or 0)) >= 25:
                pending_days.append(d)

        total_days = len(ordered_days)
        already_done = total_days - len(pending_days)
        if not pending_days:
            self._set_state(
                running=False,
                current_day="",
                synced_days=total_days,
                total_days=total_days,
                last_error="",
                message=f"Otomatik güncel ({total_days}/{total_days} gün)",
            )
            return

        self._set_state(
            running=True,
            synced_days=already_done,
            total_days=total_days,
            last_error="",
        )

        done_cnt = already_done
        for d in pending_days:
            if self._stop_event.is_set():
                break
            self._set_state(
                running=True,
                current_day=d,
                synced_days=done_cnt,
                total_days=total_days,
                message=f"Otomatik örülüyor · {d} ({done_cnt + 1}/{total_days})",
            )
            try:
                res = analyzer.run_ai_knowledge_extraction(d)
                if res.get("ok"):
                    done_cnt += 1
                    self._set_state(
                        synced_days=done_cnt,
                        last_synced_at=datetime.now().isoformat(timespec="seconds"),
                        last_error="",
                    )
                else:
                    err_msg = str(res.get("error") or "")
                    self._set_state(last_error=err_msg[:180])
                    if "429" in err_msg or "rate" in err_msg.lower():
                        # Back off briefly on free-tier rate limits
                        if self._stop_event.wait(12):
                            break
            except Exception as exc:
                self._set_state(last_error=str(exc)[:180])

            # Gentle spacing between days to stay well below Groq TPM limits
            if self._stop_event.wait(3.5):
                break

        self._set_state(
            running=False,
            current_day="",
            synced_days=done_cnt,
            total_days=total_days,
            message=f"Otomatik güncel ({done_cnt}/{total_days} gün)",
        )

        # #6: Quietly auto-generate AI Daily Summaries & Topic Blocks for recent days without one
        self._auto_generate_daily_stories(ordered_days[-7:])

    def _auto_generate_daily_stories(self, recent_days: list) -> None:
        today_str = date.today().isoformat()
        now_dt = datetime.now()
        for d in reversed(recent_days):
            if self._stop_event.is_set():
                return
            if db.get_day_event_count(d) < 8:
                continue
            existing = db.get_ai_story(d)
            has_story = bool((existing.get("narrative") or "").strip())
            if has_story:
                if d != today_str:
                    continue
                # Refresh today's auto-summary at most every 90 minutes
                upd = existing.get("updated_at") or ""
                try:
                    if upd and (now_dt - datetime.fromisoformat(upd)).total_seconds() < 5400:
                        continue
                except Exception:
                    continue
            try:
                res = analyzer.run_ai_topic_naming(d)
                if not res.get("ok"):
                    err_s = str(res.get("error") or "")
                    if "429" in err_s or "rate" in err_s.lower():
                        return
            except Exception:
                pass
            if self._stop_event.wait(4.5):
                return

    def _loop(self) -> None:
        # Short initial delay so startup completes cleanly
        if self._stop_event.wait(3.0):
            return
        while not self._stop_event.is_set():
            self._wake_event.clear()
            try:
                self._sync_once()
            except Exception as exc:
                self._set_state(running=False, last_error=str(exc)[:180])
            # Re-check automatically every 15 minutes (or immediately if triggered)
            self._wake_event.wait(900)


graph_builder = GraphAutoBuilder()


_TASK_PLATFORM_MATCHERS: Dict[str, Any] = {
    "gemini": ("gemini.google.com", "aistudio.google.com", "gemini"),
    "youtube": ("youtube.com", "youtu.be", "youtube"),
    "google": ("google.com/search", "scholar.google", "wikipedia.org", "google arama"),
    "coding": (
        "visual studio code", "cursor", "xcode", "terminal", "iterm", "warp",
        "github.com", "stackoverflow.com", "antigravity", "gitlab.com", "replit",
    ),
    "uni": ("sowiso", "brightspace", "radboud", "ru.nl", "canvas", "osiris", "overleaf"),
    "ai_other": ("chatgpt.com", "claude.ai", "perplexity.ai", "groq.com", "openai.com"),
    "reading": ("preview", "obsidian", "notion", "arxiv.org", "medium.com", "substack", ".pdf", "antoloji"),
}

_TASK_STOPWORDS = {
    "icin", "için", "ile", "veya", "gibi", "daha", "sonra", "once", "önce",
    "hafta", "tekrar", "tekrari", "tekrarı", "calisma", "çalışma", "calismasi", "çalışması",
    "odev", "ödev", "ders", "dersi", "konu", "proje", "projesi", "okuma", "video",
}


def _session_matches_platform(plat: str, s_low: str, intent: str, kw_hits: int) -> bool:
    tokens = _TASK_PLATFORM_MATCHERS.get(plat)
    if not tokens:
        return False
    if not any(tok in s_low for tok in tokens):
        return False
    # For YouTube, require learning/deep_focus intent OR keyword match so pure entertainment never fake-drains study tasks!
    if plat == "youtube" and intent not in ("learning", "deep_focus") and kw_hits == 0:
        return False
    return True


_BILINGUAL_SYNONYM_GROUPS = [
    {"linear", "lineer", "algebra", "cebir", "matris", "matrix", "vector", "vektör", "vektor", "sowiso", "eigen"},
    {"math", "matematik", "calculus", "integral", "turev", "türev"},
    {"english", "ingilizce", "comprehensible", "vocabulary", "kelime", "ielts", "listening"},
    {"coding", "kodlama", "programming", "programlama", "python", "javascript", "github", "terminal"},
    {"finance", "finans", "altın", "altin", "kripto", "crypto", "borsa", "yatırım", "yatirim"},
    {"physics", "fizik", "chemistry", "kimya", "biology", "biyoloji"},
    {"psychology", "psikoloji", "philosophy", "felsefe", "history", "tarih"},
]


def _expand_task_keywords(raw_words: set) -> set:
    expanded = set(raw_words)
    for grp in _BILINGUAL_SYNONYM_GROUPS:
        if raw_words.intersection(grp):
            expanded.update(grp)
    return expanded


def _enrich_tasks_with_liquid(
    tasks: list,
    sessions: list,
    day_str: str,
    live_status: Dict[str, Any],
) -> list:
    now_dt = datetime.now()
    today_str = date.today().isoformat()
    live_hay = f"{live_status.get('current_app', '')} {live_status.get('current_title', '')}".lower()

    task_kws: Dict[int, set] = {}
    auto_secs: Dict[int, float] = {int(t["id"]): 0.0 for t in tasks}
    source_buckets: Dict[int, Dict[str, float]] = {int(t["id"]): {} for t in tasks}

    for t in tasks:
        words = set(re.findall(r"[a-zA-ZçğıöşüÇĞİÖŞÜ0-9]{4,}", (t.get("title") or "").lower())) - _TASK_STOPWORDS
        task_kws[int(t["id"])] = _expand_task_keywords(words)

    for s in sessions:
        dur = int(s.get("duration_seconds") or 0)
        intent = s.get("intent") or ""
        if dur <= 0 or intent == "idle":
            continue
        s_low = f"{s.get('app_name', '')} {s.get('domain', '')} {s.get('title', '')} {s.get('url', '')}".lower()
        # Ignore obvious pure entertainment / social feeds unless explicitly matched by keyword
        if intent == "drift" and any(x in s_low for x in ("instagram", "x.com", "twitter", "kick.com", "twitch", "netflix", "skyshowtime")):
            continue

        scored = []
        for t in tasks:
            tid = int(t["id"])
            kws = task_kws[tid]
            kw_hits = sum(1 for kw in kws if kw in s_low)
            plats = t.get("platforms") or []
            plat_hits = sum(1 for p in plats if _session_matches_platform(p, s_low, intent, kw_hits))
            score = kw_hits * 12 + plat_hits * 5
            if score >= 5:
                scored.append((score, tid))

        if not scored:
            continue
        best_score = max(sc for sc, _ in scored)
        winners = [tid for sc, tid in scored if sc == best_score]
        share = dur / len(winners)
        src_label = (s.get("domain") or s.get("app_name") or "Aktivite").replace("www.", "")
        for tid in winners:
            auto_secs[tid] += share
            source_buckets[tid][src_label] = source_buckets[tid].get(src_label, 0.0) + share

    enriched = []
    for t in tasks:
        tid = int(t["id"])
        auto_s = int(round(auto_secs.get(tid, 0.0)))
        manual_s = int(t.get("manual_seconds") or 0)
        running_elapsed = 0
        is_running = bool(t.get("timer_started_at"))
        if is_running:
            try:
                running_elapsed = max(0, int((now_dt - datetime.fromisoformat(t["timer_started_at"])).total_seconds()))
                running_elapsed = min(running_elapsed, 28800)
            except Exception:
                running_elapsed = 0
        total_manual_s = manual_s + running_elapsed
        spent_s = auto_s + total_manual_s
        target_min = int(t.get("target_minutes") or 0)
        eff_target_s = max(60, (target_min if target_min > 0 else 60) * 60)
        rem_s = max(0, eff_target_s - spent_s)
        is_done = bool(t.get("completed"))

        drained_pct = 100.0 if is_done else min(100.0, round((spent_s / eff_target_s) * 100, 1))
        remaining_pct = 0.0 if is_done else max(0.0, round(100.0 - drained_pct, 1))

        # Check if user is actively draining this task RIGHT NOW (live timer or active matching platform)
        live_plat_match = False
        if day_str == today_str and not is_done and not live_status.get("paused"):
            for p in t.get("platforms") or []:
                if any(tok in live_hay for tok in _TASK_PLATFORM_MATCHERS.get(p, ())):
                    live_plat_match = True
                    break

        top_srcs = sorted(source_buckets[tid].items(), key=lambda x: -x[1])[:3]
        matched_sources = [f"{nm} · {max(1, round(sc / 60))} dk" for nm, sc in top_srcs if sc >= 30]
        if total_manual_s >= 30:
            matched_sources.append(f"Manuel · {max(1, round(total_manual_s / 60))} dk")

        item = dict(t)
        item.update(
            {
                "auto_seconds": auto_s,
                "manual_seconds": total_manual_s,
                "spent_seconds": spent_s,
                "target_seconds": eff_target_s,
                "remaining_seconds": 0 if is_done else rem_s,
                "drained_pct": drained_pct,
                "remaining_pct": remaining_pct,
                "is_running": is_running,
                "is_flowing": (is_running or live_plat_match) and remaining_pct > 0,
                "matched_sources": matched_sources,
            }
        )
        enriched.append(item)
    return enriched


_shield_day_cache: Dict[str, Any] = {"ts": 0.0, "day": "", "focus_sec": 0}
_ext_bridge_state: Dict[str, Any] = {"last_ping": 0.0, "version": ""}


def _get_today_focus_seconds_fast() -> int:
    today_str = date.today().isoformat()
    now_ts = time.time()
    if _shield_day_cache["day"] == today_str and (now_ts - _shield_day_cache["ts"]) < 8.0:
        tracked = int(_shield_day_cache["focus_sec"])
    else:
        try:
            d_data = analyzer.analyze_day(today_str)
            tracked = int((d_data.get("summary") or {}).get("focus_seconds") or 0)
        except Exception:
            tracked = 0
        _shield_day_cache["ts"] = now_ts
        _shield_day_cache["day"] = today_str
        _shield_day_cache["focus_sec"] = tracked

    # Include manual & live-timer task seconds immediately
    now_dt = datetime.now()
    manual_total = 0
    for t in db.list_tasks(today_str):
        manual_total += int(t.get("manual_seconds") or 0)
        if t.get("timer_started_at"):
            try:
                el = max(0, int((now_dt - datetime.fromisoformat(t["timer_started_at"])).total_seconds()))
                manual_total += min(el, 28800)
            except Exception:
                pass
    return tracked + manual_total


def _hhmm_to_minutes(hhmm: str, fallback: int) -> int:
    m = re.match(r"^(\d{1,2}):(\d{2})$", str(hhmm or "").strip())
    if not m:
        return fallback
    return max(0, min(1439, int(m.group(1)) * 60 + int(m.group(2))))


def _is_in_bedtime_window(now_dt: datetime, start_hhmm: str = "22:00", end_hhmm: str = "06:00") -> bool:
    cur_m = now_dt.hour * 60 + now_dt.minute
    start_m = _hhmm_to_minutes(start_hhmm, 22 * 60)
    end_m = _hhmm_to_minutes(end_hhmm, 6 * 60)
    if start_m > end_m:
        # Overnight window (e.g., 22:00 -> 06:00)
        return cur_m >= start_m or cur_m < end_m
    if start_m < end_m:
        return start_m <= cur_m < end_m
    return False


_YT_EDU_KEYWORDS = (
    "linear algebra", "lineer cebir", "linear map", "linear transformation", "linear independence",
    "matrix", "matris", "eigenvalue", "eigenvector", "vector space", "vektör", "calculus",
    "integral", "derivative", "türev", "math", "matematik", "physics", "fizik", "chemistry",
    "lecture", "tutorial", "course", "ders", "konu anlatımı", "soru çözümü", "exam", "vize", "final",
    "programming", "python", "javascript", "typescript", "algorithm", "data structure", "coding",
    "computer science", "machine learning", "deep learning", "neural network", "sqlite", "github",
    "3blue1brown", "khan academy", "mit ", "stanford", "harvard", "cs50", "radboud", "sowiso",
    "comprehensible input", "learn english", "ingilizce", "grammar", "ielts", "toefl", "vocabulary",
    "explained", "proof", "theorem", "crash course", "how to build", "architecture", "system design",
    "documentation", "react", "swift", "rust", "c++", "java ", "sql ", "docker", "linux",
)

_YT_ENTERTAINMENT_BLOCK_KEYWORDS = (
    "shorts", "#shorts", "stream", "canlı yayın", "live stream", "drama", "reaction", "izliyor",
    "ban talepleri", "vlog", "komik", "funny", "meme", "gameplay", "oyun", "official video",
    "official live", "music video", "trailer", "teaser", "dizi", "sezon", "bölüm", "episode",
    "studio tour", "room tour", "oda dekoru", "unboxing", "prank", "challenge", "tier list",
    "gossip", "magazin", "highlights", "özet maç", "goal", "podcast clip", "standup",
)


def _is_educational_youtube(title: str, url: str, today_tasks: list) -> Tuple[bool, str]:
    low_url = str(url or "").lower()
    if "/shorts/" in low_url or "/feed/" in low_url or "/gaming" in low_url:
        return (False, "shorts_or_feed")
    if "youtube.com/watch" not in low_url and "youtu.be/" not in low_url:
        return (False, "homepage")

    clean_t = re.sub(r"^\(\d+\)\s*", "", str(title or "")).strip()
    clean_t = re.sub(r"\s*[-–—]\s*YouTube\s*$", "", clean_t, flags=re.I).strip()
    low_t = clean_t.lower()
    if not low_t or low_t in ("youtube", "loading"):
        # Title hasn't finished loading yet — let extension wait briefly
        return (True, "loading")

    if any(bad in low_t for bad in _YT_ENTERTAINMENT_BLOCK_KEYWORDS):
        return (False, "entertainment")

    # 1. Check direct match against ANY unfinished task's expanded bilingual keywords!
    for t in today_tasks:
        if t.get("completed"):
            continue
        words = set(re.findall(r"[a-zA-ZçğıöşüÇĞİÖŞÜ0-9]{4,}", (t.get("title") or "").lower())) - _TASK_STOPWORDS
        expanded = _expand_task_keywords(words)
        if any(kw in low_t for kw in expanded):
            return (True, f"task:{t.get('title', '')[:32]}")

    # 2. Check general educational / academic / coding / language keywords
    if any(kw in low_t for kw in _YT_EDU_KEYWORDS):
        return (True, "educational_video")

    return (False, "non_educational")


def _build_bottle_history(anchor_day_str: str) -> Dict[str, Any]:
    from datetime import timedelta as td_cls

    today_dt = date.today()
    try:
        anchor_dt = date.fromisoformat(anchor_day_str)
    except Exception:
        anchor_dt = today_dt
    # Keep 7-day strip anchored to today unless user explicitly jumped >6 days back
    end_dt = today_dt if (today_dt - anchor_dt).days < 7 and anchor_dt <= today_dt else anchor_dt
    tr_days = ["Pzt", "Sal", "Çar", "Per", "Cum", "Cmt", "Paz"]

    days_list = []
    week_focus_sec = 0
    for offset in range(6, -1, -1):
        d_obj = end_dt - td_cls(days=offset)
        d_str = d_obj.isoformat()
        plan = db.get_daily_plan(d_str)
        target_sec = max(60, int(plan["target_minutes"]) * 60)
        if d_str == today_dt.isoformat():
            f_sec = _get_today_focus_seconds_fast()
        else:
            d_data = analyzer.analyze_day(d_str)
            tracked = int((d_data.get("summary") or {}).get("focus_seconds") or 0)
            manual = sum(int(t.get("manual_seconds") or 0) for t in db.list_tasks(d_str))
            f_sec = tracked + manual
        week_focus_sec += f_sec
        fill_pct = min(100.0, round((f_sec / target_sec) * 100, 1))
        days_list.append(
            {
                "day": d_str,
                "weekday_short": tr_days[d_obj.weekday()],
                "day_num": d_obj.day,
                "is_today": d_obj == today_dt,
                "focus_seconds": f_sec,
                "target_minutes": int(plan["target_minutes"]),
                "fill_pct": fill_pct,
                "goal_reached": f_sec >= target_sec,
            }
        )

    # Calculate active consecutive streak (checking up to 14 days back from today/yesterday)
    streak = 0
    for back in range(0, 14):
        d_obj = today_dt - td_cls(days=back)
        d_str = d_obj.isoformat()
        plan = db.get_daily_plan(d_str)
        target_sec = max(60, int(plan["target_minutes"]) * 60)
        if back == 0:
            f_sec = _get_today_focus_seconds_fast()
            if f_sec >= target_sec:
                streak += 1
            else:
                # Today isn't over yet — don't break streak if yesterday was filled!
                continue
        else:
            d_data = analyzer.analyze_day(d_str)
            tracked = int((d_data.get("summary") or {}).get("focus_seconds") or 0)
            manual = sum(int(t.get("manual_seconds") or 0) for t in db.list_tasks(d_str))
            if (tracked + manual) >= target_sec:
                streak += 1
            else:
                break

    return {
        "days": days_list,
        "streak_days": streak,
        "week_focus_seconds": week_focus_sec,
        "goals_hit_7d": sum(1 for x in days_list if x["goal_reached"]),
    }


def _get_shield_state(include_tasks: bool = False) -> Dict[str, Any]:
    now_dt = datetime.now()
    today_str = date.today().isoformat()
    settings = db.get_all_settings()
    enabled = bool(settings.get("shield_enabled", True))
    smart_yt_study = bool(settings.get("shield_smart_yt_study", True))
    bedtime_enabled = bool(settings.get("shield_bedtime_enabled", True))
    bedtime_start = str(settings.get("shield_bedtime_start") or "22:00")
    bedtime_end = str(settings.get("shield_bedtime_end") or "06:00")
    is_bedtime = bedtime_enabled and _is_in_bedtime_window(now_dt, bedtime_start, bedtime_end)

    domains = [
        db._normalize_domain_key(d)
        for d in (settings.get("shield_domains") or db.DEFAULT_SHIELD_DOMAINS)
        if str(d).strip()
    ]
    domains = sorted(set(d for d in domains if d))

    plan = db.get_daily_plan(today_str)
    target_sec = max(60, int(plan["target_minutes"]) * 60)
    focus_sec = _get_today_focus_seconds_fast()
    goal_reached = focus_sec >= target_sec
    fill_pct = min(100.0, round((focus_sec / target_sec) * 100, 1))
    passes = db.get_active_shield_passes()

    ext_connected = (time.time() - float(_ext_bridge_state["last_ping"])) < 25.0
    ext_ver = str(_ext_bridge_state.get("version") or "")
    ext_shield_ready = ext_connected and ext_ver.startswith("2.")

    active = bool(is_bedtime or (enabled and not goal_reached))
    block_reason = "bedtime" if is_bedtime else ("focus" if (enabled and not goal_reached) else "unlocked")
    app_blocker_enabled = bool(settings.get("shield_app_blocker_enabled", True))
    blocked_apps = [
        str(a).strip()
        for a in (settings.get("shield_blocked_apps") or db.DEFAULT_SHIELD_APPS)
        if str(a).strip()
    ]

    out: Dict[str, Any] = {
        "today": today_str,
        "now_hhmm": now_dt.strftime("%H:%M"),
        "enabled": enabled,
        "active": active,
        "block_reason": block_reason,
        "smart_yt_study": smart_yt_study,
        "app_blocker_enabled": app_blocker_enabled,
        "blocked_apps": blocked_apps,
        "bedtime_enabled": bedtime_enabled,
        "bedtime_start": bedtime_start,
        "bedtime_end": bedtime_end,
        "is_bedtime": is_bedtime,
        "goal_reached": goal_reached,
        "focus_seconds": focus_sec,
        "target_seconds": target_sec,
        "target_minutes": int(plan["target_minutes"]),
        "remaining_seconds": max(0, target_sec - focus_sec),
        "fill_pct": fill_pct,
        "user_name": (settings.get("user_name") or "").strip(),
        "reward_note": (plan.get("reward_note") or "").strip(),
        "intention": (db.get_reflection(today_str).get("intention") or "").strip(),
        "blocked_domains": domains,
        "active_passes": passes,
        "extension_connected": ext_connected,
        "extension_version": ext_ver,
        "extension_shield_ready": ext_shield_ready,
    }
    if include_tasks:
        raw_tasks = db.list_tasks(today_str)
        day_data = analyzer.analyze_day(today_str)
        out["tasks"] = _enrich_tasks_with_liquid(
            raw_tasks, day_data.get("sessions") or [], today_str, collector.get_status()
        )
        out["parking_lot"] = db.list_parking_items(today_str)
    return out


def _export_dots_markdown() -> str:
    graph = db.get_graph_data()
    dots = graph["nodes"]
    link_map: Dict[int, list] = {}
    title_map = {d["id"]: d["title"] for d in dots}
    for lnk in graph["links"]:
        s, t = lnk["source"], lnk["target"]
        link_map.setdefault(s, []).append(title_map.get(t, f"Dot #{t}"))
        link_map.setdefault(t, []).append(title_map.get(s, f"Dot #{s}"))

    lines = ["# Lucid Second Brain — Dot Arşivi\n"]
    for d in dots:
        lines.append(f"## {d['title']}")
        total_min = round((d.get("total_seconds") or 0) / 60)
        lines.append(f"- **Son Tarih:** {d.get('last_day') or d['day']}  |  **Toplam Süre:** {total_min} dk  |  **Tür:** `{d['source_type']}`")
        if d.get("tags"):
            lines.append("- **Etiketler:** " + " ".join(f"#{t}" for t in d["tags"]))
        if d.get("source_url"):
            lines.append(f"- **Kaynak:** {d['source_url']}")
        if d.get("recall_note"):
            lines.append(f"\n> **Notum:** {d['recall_note']}")
        if d.get("summary"):
            lines.append(f"\n{d['summary']}")
        if d.get("day_breakdown"):
            lines.append("\n### Tüketim Geçmişi")
            for grp in d["day_breakdown"]:
                lines.append(f"- **{grp['day']}** ({max(1, round(grp['total_seconds'] / 60))} dk)")
                for lg in grp["logs"]:
                    lines.append(f"  - `{lg['start_hhmm']}–{lg['end_hhmm']}` {lg['title']} ({max(1, round(lg['duration_seconds'] / 60))} dk)")
        related = link_map.get(d["id"], [])
        if related:
            lines.append("\n**Bağlantılı Dot'lar:** " + ", ".join(f"[[{r}]]" for r in related))
        lines.append("\n---\n")
    return "\n".join(lines)


class LucidHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        # Keep terminal quiet except startup/errors
        pass

    def _send_json(self, payload: Any, status: int = 200) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.end_headers()
        self.wfile.write(raw)

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.end_headers()

    def _send_text(self, text: str, content_type: str = "text/plain; charset=utf-8", filename: str = "") -> None:
        raw = text.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(raw)))
        if filename:
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        self.end_headers()
        self.wfile.write(raw)

    def _read_json(self) -> Dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        body = self.rfile.read(length).decode("utf-8", errors="replace")
        try:
            return json.loads(body)
        except Exception:
            return {}

    def _serve_static(self, rel_path: str) -> None:
        if not rel_path or rel_path == "/":
            rel_path = "index.html"
        else:
            rel_path = rel_path.lstrip("/")
        target = (WEB_DIR / rel_path).resolve()
        if not str(target).startswith(str(WEB_DIR.resolve())) or not target.is_file():
            self.send_error(404, "Not Found")
            return
        mime, _ = mimetypes.guess_type(str(target))
        content = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", f"{mime or 'application/octet-stream'}; charset=utf-8" if (mime or "").startswith("text/") or mime == "application/javascript" else (mime or "application/octet-stream"))
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(content)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        if path == "/api/health":
            self._send_json({"ok": True, "app": "lucid"})
            return

        if path == "/api/status":
            self._send_json(
                {
                    "collector": collector.get_status(),
                    "graph_sync": graph_builder.get_status(),
                    "available_days": db.get_available_days(),
                    "today": date.today().isoformat(),
                    "has_demo_data": db.has_demo_data(),
                    "dots_count": len(db.list_dots()),
                }
            )
            return

        if path == "/api/day":
            day_str = (qs.get("date") or [date.today().isoformat()])[0]
            self._send_json(analyzer.analyze_day(day_str))
            return

        if path == "/api/week":
            day_str = (qs.get("date") or [date.today().isoformat()])[0]
            self._send_json(analyzer.analyze_week(day_str))
            return

        if path == "/api/insights/trends":
            day_str = (qs.get("date") or [date.today().isoformat()])[0]
            self._send_json(analyzer.analyze_weekly_trends(day_str))
            return

        if path == "/api/shield/running-apps":
            from .collector import list_running_gui_apps
            self._send_json({"apps": list_running_gui_apps()})
            return

        if path == "/api/dots":
            q = (qs.get("q") or [""])[0]
            self._send_json({"dots": db.list_dots(q)})
            return

        if path == "/api/graph":
            payload = db.get_graph_data()
            payload["graph_sync"] = graph_builder.get_status()
            self._send_json(payload)
            return

        if path == "/api/plan":
            day_str = (qs.get("date") or [date.today().isoformat()])[0]
            plan = db.get_daily_plan(day_str)
            ref = db.get_reflection(day_str)
            raw_tasks = db.list_tasks(day_str)
            day_data = analyzer.analyze_day(day_str)
            summ = day_data.get("summary") or {}
            sessions = day_data.get("sessions") or []

            tasks = _enrich_tasks_with_liquid(raw_tasks, sessions, day_str, collector.get_status())
            total_manual_sec = sum(int(t.get("manual_seconds") or 0) for t in tasks)
            tracked_focus_sec = int(summ.get("focus_seconds") or 0)
            focus_sec = tracked_focus_sec + total_manual_sec
            target_sec = max(60, int(plan["target_minutes"]) * 60)
            raw_pct = round((focus_sec / target_sec) * 100, 1)
            fill_pct = min(100.0, raw_pct)

            # Group productive sessions + manual task study so user sees what poured water into the glass bottle
            contrib_map: Dict[str, Dict[str, Any]] = {}
            for s in sessions:
                if s.get("intent") not in ("deep_focus", "learning"):
                    continue
                label = (s.get("title") or s.get("domain") or s.get("app_name") or "").strip()
                if not label:
                    continue
                key = label.lower()[:48]
                item = contrib_map.setdefault(
                    key,
                    {
                        "title": label[:72],
                        "source": s.get("domain") or s.get("app_name") or "",
                        "intent": s.get("intent"),
                        "intent_label": s.get("intent_label") or "",
                        "seconds": 0,
                    },
                )
                item["seconds"] += int(s.get("duration_seconds") or 0)
            for t in tasks:
                ms = int(t.get("manual_seconds") or 0)
                if ms >= 30:
                    contrib_map[f"manual_{t['id']}"] = {
                        "title": f"⏱ {t['title'][:64]} (Manuel / Sayaç)",
                        "source": "Odak Görevi",
                        "intent": "deep_focus",
                        "intent_label": "Görev Sayacı",
                        "seconds": ms,
                    }
            contributors = sorted(contrib_map.values(), key=lambda x: -x["seconds"])[:8]

            self._send_json(
                {
                    "day": day_str,
                    "plan": plan,
                    "intention": ref.get("intention") or "",
                    "tasks": tasks,
                    "parking_lot": db.list_parking_items(day_str),
                    "history_7d": _build_bottle_history(day_str),
                    "prev_unfinished_count": db.count_prev_unfinished_tasks(day_str),
                    "bottle": {
                        "focus_seconds": focus_sec,
                        "tracked_focus_seconds": tracked_focus_sec,
                        "manual_focus_seconds": total_manual_sec,
                        "deep_focus_seconds": int(summ.get("deep_focus_seconds") or 0),
                        "learning_seconds": int(summ.get("learning_seconds") or 0),
                        "drift_seconds": int(summ.get("drift_seconds") or 0),
                        "rest_seconds": int(summ.get("rest_seconds") or 0),
                        "active_seconds": int(summ.get("active_seconds") or 0),
                        "target_seconds": target_sec,
                        "target_minutes": int(plan["target_minutes"]),
                        "fill_pct": fill_pct,
                        "raw_pct": raw_pct,
                        "remaining_seconds": max(0, target_sec - focus_sec),
                        "goal_reached": focus_sec >= target_sec,
                        "any_flowing": any(bool(t.get("is_flowing")) for t in tasks),
                        "contributors": contributors,
                    },
                }
            )
            return

        if path == "/api/shield":
            self._send_json(_get_shield_state(include_tasks=True))
            return

        if path == "/api/settings":
            s = db.get_all_settings()
            # Indicate whether key is set without exposing full secret unnecessarily
            key_val = s.get("ai_api_key", "")
            s["ai_api_key_set"] = bool(key_val)
            s["ai_api_key_masked"] = (key_val[:4] + "••••" + key_val[-4:]) if len(key_val) > 10 else ("••••" if key_val else "")
            s["ai_api_key"] = ""
            self._send_json(s)
            return

        if path == "/api/import/status":
            self._send_json(importer.get_import_sources_status())
            return

        if path == "/api/export/markdown":
            md = _export_dots_markdown()
            self._send_text(md, "text/markdown; charset=utf-8", f"lucid-dots-{date.today().isoformat()}.md")
            return

        # Static assets
        self._serve_static(path)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        body = self._read_json()

        if path == "/api/browser-heartbeat":
            _ext_bridge_state["last_ping"] = time.time()
            if body.get("ext_version"):
                _ext_bridge_state["version"] = str(body.get("ext_version"))
            collector.receive_browser_heartbeat(body)
            self._send_json({"ok": True, "shield": _get_shield_state(include_tasks=False)})
            return

        if path == "/api/shield/pass":
            domain = body.get("domain") or ""
            minutes = int(body.get("minutes") or 3)
            if not domain:
                self._send_json({"error": "domain gerekli"}, 400)
                return
            p = db.grant_shield_pass(domain, minutes)
            self._send_json({"ok": True, "pass": p, "shield": _get_shield_state(include_tasks=False)})
            return

        if path == "/api/shield/reflect-pass":
            domain = body.get("domain") or ""
            text = str(body.get("text") or "").strip()
            words = re.findall(r"[A-Za-zçğıöşüÇĞİÖŞÜ0-9']+", text)
            unique_meaningful = {w.lower() for w in words if len(w) >= 3}
            if len(words) < 100:
                self._send_json({"error": f"En az 100 kelime yazmalısın (şu an {len(words)}/100)."}, 400)
                return
            if len(unique_meaningful) < 28:
                self._send_json({"error": "Aynı kelimeleri tekrar etmek yerine gerçekten düşüncelerini yaz (en az 28 farklı kelime)."}, 400)
                return
            today_str = date.today().isoformat()
            db.save_shield_reflection(today_str, domain, text, len(words))
            p = db.grant_shield_pass(domain, 3)
            self._send_json({"ok": True, "pass": p, "word_count": len(words), "shield": _get_shield_state(include_tasks=False)})
            return

        if path == "/api/shield/check-url":
            url = str(body.get("url") or "")
            title = str(body.get("title") or "")
            sh = _get_shield_state(include_tasks=False)
            if not sh["active"]:
                self._send_json({"allow": True, "reason": "shield_inactive"})
                return
            if sh["is_bedtime"] or not sh["smart_yt_study"]:
                self._send_json({"allow": False, "reason": "bedtime_or_strict"})
                return
            allow, why = _is_educational_youtube(title, url, db.list_tasks(date.today().isoformat()))
            self._send_json({"allow": allow, "reason": why})
            return

        if path == "/api/parking-lot":
            day_str = body.get("day") or date.today().isoformat()
            text = (body.get("text") or "").strip()
            if not text:
                self._send_json({"error": "Park edilecek not gerekli"}, 400)
                return
            item = db.add_parking_item(
                day_str,
                text=text,
                source_domain=body.get("source_domain", ""),
                source_url=body.get("source_url", ""),
            )
            self._send_json({"ok": True, "item": item}, 201)
            return

        if path == "/api/intent-override":
            day_str = body.get("day") or date.today().isoformat()
            session_key = body.get("session_key", "")
            intent = body.get("intent", "")
            if not session_key or intent not in analyzer.INTENT_META:
                self._send_json({"error": "Geçersiz parametre"}, 400)
                return
            db.set_intent_override(day_str, session_key, intent)
            self._send_json({"ok": True})
            return

        if path == "/api/recall/dismiss":
            day_str = body.get("day") or date.today().isoformat()
            key = body.get("candidate_key", "")
            if not key:
                self._send_json({"error": "candidate_key gerekli"}, 400)
                return
            db.set_recall_status(day_str, key, "dismissed")
            self._send_json({"ok": True})
            return

        if path == "/api/dots":
            if not (body.get("title") or "").strip():
                self._send_json({"error": "Başlık gerekli"}, 400)
                return
            dot = db.create_dot(body)
            self._send_json({"ok": True, "dot": dot}, 201)
            return

        if path == "/api/links":
            try:
                s_id = int(body["source_id"])
                t_id = int(body["target_id"])
            except Exception:
                self._send_json({"error": "Geçersiz dot ID"}, 400)
                return
            ok = db.create_dot_link(s_id, t_id, body.get("reason", "Manuel bağlantı"), "manual")
            self._send_json({"ok": ok})
            return

        if path == "/api/reflection":
            day_str = body.get("day") or date.today().isoformat()
            ref = db.save_reflection(
                day_str,
                intention=body.get("intention"),
                reflection=body.get("reflection"),
            )
            self._send_json({"ok": True, "reflection": ref})
            return

        if path == "/api/ai/test":
            res = analyzer.test_ai_connection()
            self._send_json(res, 200 if res.get("ok") else 400)
            return

        if path == "/api/ai/analyze":
            day_str = body.get("day") or date.today().isoformat()
            res = analyzer.run_ai_deep_analysis(day_str)
            self._send_json(res, 200 if res.get("ok") else 400)
            return

        if path == "/api/ai/chat":
            question = str(body.get("question") or "").strip()
            history = body.get("history") if isinstance(body.get("history"), list) else []
            scope = str(body.get("scope") or "all")
            cluster_id = str(body.get("cluster_id") or "")
            res = analyzer.chat_with_lucid_data(question, history=history, scope=scope, cluster_id=cluster_id)
            self._send_json(res, 200 if res.get("ok") else 400)
            return

        if path == "/api/ai/name-topics":
            day_str = body.get("day") or date.today().isoformat()
            res = analyzer.run_ai_topic_naming(day_str)
            self._send_json(res, 200 if res.get("ok") else 400)
            return

        if path == "/api/ai/extract-dots":
            day_str = body.get("day") or date.today().isoformat()
            res = analyzer.run_ai_knowledge_extraction(day_str)
            self._send_json(res, 200 if res.get("ok") else 400)
            return

        if path == "/api/graph/sync":
            graph_builder.trigger(force=bool(body.get("force", False)))
            self._send_json({"ok": True, "graph_sync": graph_builder.get_status()})
            return

        if path == "/api/tasks":
            day_str = body.get("day") or date.today().isoformat()
            title = (body.get("title") or "").strip()
            if not title:
                self._send_json({"error": "Görev başlığı gerekli"}, 400)
                return
            task = db.create_task(
                day_str,
                title=title,
                category=body.get("category", "study"),
                target_minutes=int(body.get("target_minutes") or 0),
                priority=body.get("priority", "normal"),
                platforms=body.get("platforms") or [],
            )
            self._send_json({"ok": True, "task": task}, 201)
            return

        m_timer = re.match(r"^/api/tasks/(\d+)/timer$", path)
        if m_timer:
            updated = db.toggle_task_timer(int(m_timer.group(1)))
            if not updated:
                self._send_json({"error": "Görev bulunamadı"}, 404)
                return
            self._send_json({"ok": True, "task": updated})
            return

        m_log = re.match(r"^/api/tasks/(\d+)/log$", path)
        if m_log:
            delta_sec = int(body.get("delta_seconds") or 0)
            updated = db.add_task_manual_seconds(int(m_log.group(1)), delta_sec)
            if not updated:
                self._send_json({"error": "Görev bulunamadı"}, 404)
                return
            self._send_json({"ok": True, "task": updated})
            return

        if path == "/api/tasks/carry-over":
            day_str = body.get("day") or date.today().isoformat()
            copied = db.carry_over_unfinished_tasks(day_str)
            self._send_json({"ok": True, "copied": copied})
            return

        if path == "/api/topic-override":
            day_str = body.get("day") or date.today().isoformat()
            block_key = (body.get("block_key") or "").strip()
            title = (body.get("title") or "").strip()
            color = (body.get("color") or "").strip()
            if not block_key or not title:
                self._send_json({"error": "block_key ve title gerekli"}, 400)
                return
            db.save_topic_override(day_str, block_key, title, color)
            self._send_json({"ok": True})
            return

        if path == "/api/collector/toggle":
            settings = db.get_all_settings()
            new_paused = not bool(settings.get("collector_paused", False))
            db.update_settings({"collector_paused": new_paused})
            self._send_json({"ok": True, "paused": new_paused})
            return

        if path == "/api/import/chrome":
            days = int(body.get("days", 14))
            res = importer.import_chrome_history(days=days)
            if res.get("ok"):
                graph_builder.trigger()
            self._send_json(res, 200 if res.get("ok") else 400)
            return

        if path == "/api/import/macos":
            days = int(body.get("days", 14))
            res = importer.import_macos_knowledgec(days=days)
            self._send_json(res, 200 if res.get("ok") else 400)
            return

        if path == "/api/import/facetime":
            days = int(body.get("days", 30))
            res = importer.import_facetime_call_history(days=days)
            self._send_json(res, 200 if res.get("ok") else 400)
            return

        if path == "/api/import/youtube-takeout":
            days = int(body.get("days", 30))
            raw_json = body.get("content", "")
            if not raw_json:
                self._send_json({"ok": False, "error": "watch-history.json içeriği boş."}, 400)
                return
            res = importer.import_youtube_takeout(raw_json_text=raw_json, days=days)
            self._send_json(res, 200 if res.get("ok") else 400)
            return

        if path == "/api/demo/seed":
            day_str = body.get("day") or date.today().isoformat()
            res = demo_data.seed_demo_day(day_str)
            self._send_json({"ok": True, **res})
            return

        if path == "/api/demo/clear":
            res = db.clear_demo_data()
            self._send_json({"ok": True, **res})
            return

        self._send_json({"error": "Not found"}, 404)

    def do_PUT(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        body = self._read_json()

        m = re.match(r"^/api/dots/(\d+)$", path)
        if m:
            dot_id = int(m.group(1))
            updated = db.update_dot(dot_id, body)
            if not updated:
                self._send_json({"error": "Dot bulunamadı"}, 404)
                return
            self._send_json({"ok": True, "dot": updated})
            return

        if path == "/api/shield":
            updates: Dict[str, Any] = {}
            if "enabled" in body:
                updates["shield_enabled"] = bool(body["enabled"])
            if "smart_yt_study" in body:
                updates["shield_smart_yt_study"] = bool(body["smart_yt_study"])
            if "app_blocker_enabled" in body:
                updates["shield_app_blocker_enabled"] = bool(body["app_blocker_enabled"])
            if "blocked_apps" in body and isinstance(body["blocked_apps"], list):
                clean_apps = sorted(
                    {str(a).strip()[:60] for a in body["blocked_apps"] if str(a).strip()},
                    key=lambda x: x.lower(),
                )
                updates["shield_blocked_apps"] = clean_apps
            if "bedtime_enabled" in body:
                updates["shield_bedtime_enabled"] = bool(body["bedtime_enabled"])
            if "bedtime_start" in body and re.match(r"^\d{1,2}:\d{2}$", str(body["bedtime_start"]).strip()):
                updates["shield_bedtime_start"] = str(body["bedtime_start"]).strip()
            if "bedtime_end" in body and re.match(r"^\d{1,2}:\d{2}$", str(body["bedtime_end"]).strip()):
                updates["shield_bedtime_end"] = str(body["bedtime_end"]).strip()
            if "blocked_domains" in body and isinstance(body["blocked_domains"], list):
                clean_doms = sorted(
                    {db._normalize_domain_key(d) for d in body["blocked_domains"] if str(d).strip()}
                )
                updates["shield_domains"] = [d for d in clean_doms if d]
            if updates:
                db.update_settings(updates)
            self._send_json({"ok": True, "shield": _get_shield_state(include_tasks=False)})
            return

        if path == "/api/plan":
            day_str = body.get("day") or date.today().isoformat()
            plan = db.save_daily_plan(
                day_str,
                target_minutes=body.get("target_minutes"),
                focus_theme=body.get("focus_theme"),
                reward_note=body.get("reward_note"),
            )
            if "intention" in body:
                db.save_reflection(day_str, intention=str(body.get("intention") or ""))
            self._send_json({"ok": True, "plan": plan})
            return

        m_task = re.match(r"^/api/tasks/(\d+)$", path)
        if m_task:
            tid = int(m_task.group(1))
            updated = db.update_task(tid, body)
            if not updated:
                self._send_json({"error": "Görev bulunamadı"}, 404)
                return
            self._send_json({"ok": True, "task": updated})
            return

        m_park = re.match(r"^/api/parking-lot/(\d+)$", path)
        if m_park:
            updated = db.toggle_parking_item(int(m_park.group(1)), body.get("done"))
            if not updated:
                self._send_json({"error": "Kayıt bulunamadı"}, 404)
                return
            self._send_json({"ok": True, "item": updated})
            return

        if path == "/api/settings":
            # Keep existing API key if empty string sent while not explicitly clearing
            if "ai_api_key" in body and body["ai_api_key"] == "" and not body.get("clear_api_key"):
                body.pop("ai_api_key", None)
            body.pop("clear_api_key", None)
            db.update_settings(body)
            graph_builder.trigger()
            self._send_json({"ok": True})
            return

        self._send_json({"error": "Not found"}, 404)

    def do_DELETE(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        m = re.match(r"^/api/dots/(\d+)$", path)
        if m:
            dot_id = int(m.group(1))
            ok = db.delete_dot(dot_id)
            self._send_json({"ok": ok})
            return

        m_task = re.match(r"^/api/tasks/(\d+)$", path)
        if m_task:
            ok = db.delete_task(int(m_task.group(1)))
            self._send_json({"ok": ok})
            return

        m_park = re.match(r"^/api/parking-lot/(\d+)$", path)
        if m_park:
            ok = db.delete_parking_item(int(m_park.group(1)))
            self._send_json({"ok": ok})
            return

        if path == "/api/shield/pass":
            body = self._read_json()
            domain = body.get("domain") or ""
            ok = db.revoke_shield_pass(domain)
            self._send_json({"ok": ok, "shield": _get_shield_state(include_tasks=False)})
            return

        if path == "/api/links":
            body = self._read_json()
            try:
                ok = db.delete_dot_link(int(body["source_id"]), int(body["target_id"]))
                self._send_json({"ok": ok})
            except Exception:
                self._send_json({"error": "Geçersiz link ID"}, 400)
            return

        self._send_json({"error": "Not found"}, 404)


class ReusableThreadingHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def _run_startup_imports_bg() -> None:
    # Auto-import last 14 days of Chrome history & macOS Screen Time (when accessible)
    try:
        ch_res = importer.import_chrome_history(days=14)
        if ch_res.get("ok") and ch_res.get("events_imported", 0) > 0:
            print(
                f"✓ Chrome geçmişi otomatik senkronlandı: {ch_res['days_count']} gün, {ch_res['events_imported']} ziyaret",
                flush=True,
            )
        elif not ch_res.get("ok"):
            print(f"ℹ Chrome geçmişi atlandı: {ch_res.get('error')}", flush=True)
    except Exception as exc:
        print(f"ℹ Chrome geçmişi okunamadı: {exc}", flush=True)

    try:
        kc_res = importer.import_macos_knowledgec(days=14)
        if kc_res.get("ok") and kc_res.get("events_imported", 0) > 0:
            print(
                f"✓ macOS uygulama geçmişi (knowledgeC) senkronlandı: {kc_res['days_count']} gün, {kc_res['events_imported']} oturum",
                flush=True,
            )
        elif kc_res.get("permission_denied"):
            print(
                "ℹ macOS uygulama geçmişi (knowledgeC.db) için Tam Disk Erişimi kapalı. "
                "Açmak için: Sistem Ayarları → Gizlilik ve Güvenlik → Tam Disk Erişimi → Lucid",
                flush=True,
            )
    except Exception:
        pass

    try:
        ft_res = importer.import_facetime_call_history(days=30)
        if ft_res.get("ok") and ft_res.get("events_imported", 0) > 0:
            print(
                f"✓ FaceTime / Arama geçmişi (CallHistory.storedata) senkronlandı: {ft_res['days_count']} gün, {ft_res['events_imported']} görüşme",
                flush=True,
            )
        elif ft_res.get("permission_denied"):
            print("ℹ FaceTime geçmişi (CallHistory.storedata) için Tam Disk Erişimi gerekiyor.", flush=True)
    except Exception:
        pass


def run_server() -> None:
    import threading

    db.init_db()

    # Seed initial demo day only if DB is still completely empty
    if not db.get_events_for_day(date.today().isoformat()) and not db.list_dots():
        demo_data.seed_demo_day(date.today().isoformat())

    # Bind HTTP port FIRST so Lucid.app & browser connect in <100ms!
    server = ReusableThreadingHTTPServer((HOST, PORT), LucidHandler)
    print(f"✨ Lucid çalışıyor: http://{HOST}:{PORT}", flush=True)

    collector.set_shield_state_fn(lambda: _get_shield_state(include_tasks=False))
    collector.start()
    graph_builder.start()
    threading.Thread(target=_run_startup_imports_bg, name="LucidStartupSync", daemon=True).start()

    def _shutdown(signum: int, frame: Any) -> None:
        graph_builder.stop()
        collector.stop()
        try:
            server.server_close()
        except Exception:
            pass
        os._exit(0)

    signal.signal(signal.SIGINT, _shutdown)
    signal.signal(signal.SIGTERM, _shutdown)

    try:
        server.serve_forever()
    finally:
        graph_builder.stop()
        collector.stop()


if __name__ == "__main__":
    run_server()
