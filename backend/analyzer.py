import hashlib
import json
import re
import urllib.request
import urllib.error
from collections import defaultdict
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

from . import db

INTENT_META = {
    "deep_focus": {"label": "Derin Odak", "color": "#4ade80"},
    "learning": {"label": "Öğrenme & Araştırma", "color": "#60a5fa"},
    "communication": {"label": "İletişim", "color": "#c084fc"},
    "intentional_rest": {"label": "Bilinçli Dinlenme", "color": "#fbbf24"},
    "drift": {"label": "Sapma (Drift)", "color": "#f87171"},
    "idle": {"label": "Boşta / Mola", "color": "#64748b"},
}

DEEP_FOCUS_APPS = {
    "code", "visual studio code", "cursor", "xcode", "pycharm", "intellij idea",
    "webstorm", "terminal", "iterm2", "warp", "ghostty", "obsidian", "notion",
    "anki", "figma", "linear", "preview", "pages", "keynote", "numbers",
    "microsoft word", "microsoft excel", "latexit", "zotero", "goodnotes",
    "antigravity",
}

COMMUNICATION_APPS = {
    "slack", "messages", "whatsapp", "telegram", "discord", "mail", "spark",
    "zoom", "zoom.us", "microsoft teams", "facetime",
}

LEARNING_DOMAINS = {
    "wikipedia.org", "en.wikipedia.org", "tr.wikipedia.org",
    "docs.python.org", "developer.mozilla.org", "react.dev", "arxiv.org",
    "scholar.google.com", "stackoverflow.com", "github.com", "medium.com",
    "substack.com", "coursera.org", "udemy.com", "khanacademy.org",
    "mit.edu", "stanford.edu", "paul-graham.com", "paulgraham.com",
    "fs.blog", "waitbutwhy.com", "lesswrong.com", "news.ycombinator.com",
    "chatgpt.com", "claude.ai", "gemini.google.com", "perplexity.ai",
    "leetcode.com", "kaggle.com",
}

DRIFT_DOMAINS = {
    "instagram.com", "tiktok.com", "x.com", "twitter.com", "reddit.com",
    "eksisozluk.com", "facebook.com", "9gag.com", "twitch.tv", "kick.com",
}

LEARNING_KEYWORDS = [
    "tutorial", "lecture", "course", "explained", "ders", "konu anlatımı",
    "algorithm", "algoritma", "linear algebra", "calculus", "physics", "fizik",
    "math", "matematik", "machine learning", "deep learning", "neural",
    "python", "javascript", "rust", "system design", "architecture", "mimari",
    "documentation", "docs", "paper", "research", "neuroscience", "psychology",
    "psikoloji", "felsefe", "philosophy", "history", "tarih", "3blue1brown",
    "veritasium", "huberman", "mit ocw", "stanford", "cs50", "how to",
    "guide", "rehber", "nedir", "nasıl", "analiz", "belgesel", "documentary",
    "podcast", "interview", "book summary", "kitap", "active recall", "memory",
]

DRIFT_KEYWORDS = [
    "shorts", "reels", "fyp", "for you", "anasayfa", "home / x", "explore",
    "drama", "gossip", "magazin", "reaction", "prank", "memes", "komik",
    "top 10", "fails", "stream highlights", "unboxing",
]

CONCEPT_KEYWORDS = {
    "yapay-zeka": ["ai", "llm", "machine learning", "deep learning", "neural", "gpt", "gemini", "claude", "transformer"],
    "yazilim": ["python", "javascript", "typescript", "react", "swift", "code", "github", "api", "sqlite", "docker", "algoritma", "system design"],
    "matematik": ["linear algebra", "calculus", "eigen", "matrix", "math", "matematik", "3blue1brown", "integral", "probability", "olasılık"],
    "odak-verimlilik": ["focus", "odak", "productivity", "verimlilik", "attention", "dikkat", "dopamine", "dopamin", "habit", "alışkanlık", "deep work", "intentional"],
    "ogrenme-hafiza": ["active recall", "spaced repetition", "memory", "hafıza", "öğrenme", "learning", "neuroscience", "nörobilim", "anki", "second brain"],
    "tasarim-urun": ["design", "tasarım", "figma", "ux", "ui", "product", "ürün", "startup", "minimalism"],
    "felsefe-psikoloji": ["philosophy", "felsefe", "psychology", "psikoloji", "stoic", "meaning", "consciousness"],
    "muzik": ["spotify", "album", "playlist", "lo-fi", "lofi", "ambient", "symphony", "piano"],
}


def _clean_title(title: str) -> str:
    t = (title or "").strip()
    for suffix in (" - YouTube", " - Google Chrome", " — Mozilla Firefox", " - Wikipedia", " | Substack"):
        if t.endswith(suffix):
            t = t[: -len(suffix)].strip()
    # Remove notification counts like "(3) "
    t = re.sub(r"^\(\d+\)\s*", "", t)
    return t


def _session_key(app_name: str, domain: str, title: str) -> str:
    raw = f"{app_name.lower()}|{domain.lower()}|{_clean_title(title).lower()[:90]}"
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:12]


def classify_event_intent(
    event: Dict[str, Any],
    duration_sec: int,
    custom_focus: List[str],
    custom_drift: List[str],
) -> str:
    app = (event.get("app_name") or "").strip().lower()
    domain = (event.get("domain") or "").strip().lower()
    url = (event.get("url") or "").strip().lower()
    title = (event.get("page_title") or event.get("window_title") or "").strip().lower()
    combined = f"{app} {domain} {url} {title}"

    if app == "idle":
        return "idle"
    if app == "özel / maskelenmiş":
        return "communication"

    # Custom user keywords first
    if any(k.lower() in combined for k in custom_focus if k.strip()):
        return "deep_focus"
    if any(k.lower() in combined for k in custom_drift if k.strip()):
        return "drift"

    # YouTube needs semantic inspection (container != intent!)
    if "youtube.com" in domain or "youtu.be" in domain:
        if "/shorts/" in url or any(k in title for k in DRIFT_KEYWORDS):
            return "drift"
        if url.rstrip("/") in ("https://youtube.com", "https://www.youtube.com", "https://www.youtube.com/feed/subscriptions"):
            return "drift"
        if any(k in title for k in LEARNING_KEYWORDS):
            return "learning"
        # Sustained deliberate watching (> 6 min) vs short bounce (< 3 min)
        if duration_sec >= 360:
            return "intentional_rest"
        return "drift"

    if any(d in domain for d in DRIFT_DOMAINS):
        if duration_sec >= 900:
            return "intentional_rest"
        return "drift"

    if any(d in domain for d in LEARNING_DOMAINS):
        return "learning"

    if app in DEEP_FOCUS_APPS:
        return "deep_focus"

    if app in COMMUNICATION_APPS or any(d in domain for d in ("mail.google.com", "web.whatsapp.com", "slack.com", "discord.com")):
        return "communication"

    if "spotify" in app or "music" in app or "netflix" in domain or "primevideo" in domain:
        return "intentional_rest"

    if any(k in title for k in LEARNING_KEYWORDS):
        return "learning"

    return "intentional_rest" if duration_sec >= 480 else "communication"


def infer_tags(title: str, domain: str, app_name: str) -> List[str]:
    text = f"{title} {domain} {app_name}".lower()
    found = []
    for tag, kws in CONCEPT_KEYWORDS.items():
        if any(kw in text for kw in kws):
            found.append(tag)
    if "youtube.com" in domain and "video" not in found:
        found.append("video")
    if not found and domain:
        base = domain.split(".")[0]
        if base and base not in ("www", "m", "app"):
            found.append(base)
    return found[:4]


def infer_source_type(app_name: str, domain: str) -> str:
    d = (domain or "").lower()
    a = (app_name or "").lower()
    if "youtube.com" in d or "youtu.be" in d or "vimeo.com" in d:
        return "video"
    if d:
        return "article"
    if a in DEEP_FOCUS_APPS:
        return "deep_work"
    if "spotify" in a or "music" in a:
        return "music"
    return "note"


def build_sessions(
    events: List[Dict[str, Any]],
    overrides: Dict[str, str],
    settings: Dict[str, Any],
) -> List[Dict[str, Any]]:
    if not events:
        return []

    custom_focus = settings.get("custom_focus_keywords", [])
    custom_drift = settings.get("custom_drift_keywords", [])

    merged: List[Dict[str, Any]] = []
    for ev in events:
        app = ev.get("app_name", "Unknown")
        domain = ev.get("domain", "")
        raw_title = ev.get("page_title") or ev.get("window_title") or app
        clean_title = _clean_title(raw_title) or app
        s_key = _session_key(app, domain, clean_title)
        ts = ev["timestamp"]
        dur = max(1, int(ev.get("duration_seconds", 5)))
        media_str = (
            f"{ev.get('media_artist', '')} — {ev.get('media_title', '')}".strip(" —")
            if ev.get("media_title")
            else ""
        )

        # Merge if same key and gap <= 90s
        if merged:
            prev = merged[-1]
            try:
                prev_end = datetime.fromisoformat(prev["end_ts"])
                cur_dt = datetime.fromisoformat(ts)
                gap = (cur_dt - prev_end).total_seconds()
            except Exception:
                gap = 0
            if prev["session_key"] == s_key and 0 <= gap <= 90:
                prev["duration_seconds"] += dur
                prev["end_ts"] = ts
                prev["event_count"] += 1
                if media_str and media_str not in prev["media_tracks"]:
                    prev["media_tracks"].append(media_str)
                continue

        merged.append(
            {
                "session_key": s_key,
                "start_ts": ts,
                "end_ts": ts,
                "duration_seconds": dur,
                "app_name": app,
                "domain": domain,
                "url": ev.get("url", ""),
                "title": clean_title,
                "media_tracks": [media_str] if media_str else [],
                "event_count": 1,
                "is_demo": int(ev.get("is_demo", 0)),
            }
        )

    # Classify each merged session & refine short mid-focus bounces into drift
    for idx, sess in enumerate(merged):
        s_key = sess["session_key"]
        if s_key in overrides:
            intent = overrides[s_key]
            sess["intent_overridden"] = True
        else:
            intent = classify_event_intent(
                {
                    "app_name": sess["app_name"],
                    "domain": sess["domain"],
                    "url": sess["url"],
                    "page_title": sess["title"],
                    "window_title": sess["title"],
                },
                sess["duration_seconds"],
                custom_focus,
                custom_drift,
            )
            sess["intent_overridden"] = False
        sess["intent"] = intent
        sess["intent_label"] = INTENT_META.get(intent, INTENT_META["idle"])["label"]
        sess["intent_color"] = INTENT_META.get(intent, INTENT_META["idle"])["color"]
        sess["source_type"] = infer_source_type(sess["app_name"], sess["domain"])
        sess["suggested_tags"] = infer_tags(sess["title"], sess["domain"], sess["app_name"])
        try:
            dt = datetime.fromisoformat(sess["start_ts"])
            start_sec = dt.hour * 3600 + dt.minute * 60 + dt.second
            end_sec = min(86400, start_sec + max(10, int(sess["duration_seconds"])))
            sess["start_sec"] = start_sec
            sess["end_sec"] = end_sec
            sess["start_hhmm"] = dt.strftime("%H:%M")
            sess["hour"] = dt.hour
            eh, erem = divmod(end_sec % 86400, 3600)
            em = erem // 60
            sess["end_hhmm"] = f"{eh:02d}:{em:02d}"
        except Exception:
            sess["start_sec"] = 0
            sess["end_sec"] = 60
            sess["start_hhmm"] = "00:00"
            sess["end_hhmm"] = "00:01"
            sess["hour"] = 0

    return merged


def detect_drift_incidents(sessions: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    incidents = []
    for i in range(1, len(sessions)):
        cur = sessions[i]
        prev = sessions[i - 1]
        if cur["intent"] == "drift" and prev["intent"] in ("deep_focus", "learning") and prev["duration_seconds"] >= 300:
            # Find how long until returning to deep_focus/learning
            recovery_sec = cur["duration_seconds"]
            returned = False
            for j in range(i + 1, len(sessions)):
                nxt = sessions[j]
                if nxt["intent"] in ("deep_focus", "learning"):
                    returned = True
                    break
                if nxt["intent"] != "idle":
                    recovery_sec += nxt["duration_seconds"]
            incidents.append(
                {
                    "time": cur["start_hhmm"],
                    "from_title": prev["title"][:60],
                    "from_app": prev["app_name"],
                    "from_duration_min": round(prev["duration_seconds"] / 60),
                    "drift_title": cur["title"][:60],
                    "drift_domain": cur["domain"] or cur["app_name"],
                    "drift_duration_min": max(1, round(cur["duration_seconds"] / 60)),
                    "recovery_min": max(1, round(recovery_sec / 60)) if returned else None,
                }
            )
    return incidents


def _reconcile_events(events: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Fixes two real-world accuracy issues:
    1) Prevents double-counting when both `live` and `chrome_history` exist on the same minutes.
    2) Heals macOS Chrome multi-window AppleScript bug: if `live` was stuck on one background
       Chrome window (e.g. gemini.google.com) while `chrome_history` proves the user was actively
       navigating OTHER domains during that exact window, suppresses the ghost `live` ticks!
    """
    if not events:
        return []

    parsed: List[Tuple[int, Dict[str, Any]]] = []
    hist_visits: List[Tuple[int, int, str]] = []  # (start_sec, end_sec, domain)
    live_domains_by_min: Dict[int, set] = defaultdict(set)
    has_exact_facetime = any((ev.get("source") == "facetime_callhistory") for ev in events)

    for ev in events:
        try:
            dt = datetime.fromisoformat(ev["timestamp"])
            sec = dt.hour * 3600 + dt.minute * 60 + dt.second
        except Exception:
            continue
        parsed.append((sec, ev))
        src = ev.get("source") or "live"
        dom = (ev.get("domain") or "").lower()
        dur = max(5, int(ev.get("duration_seconds", 5)))
        if src == "chrome_history" and dom:
            hist_visits.append((sec, sec + dur, dom))
        elif src == "live" and dom:
            live_domains_by_min[sec // 60].add(dom)

    if not hist_visits and not has_exact_facetime:
        return events

    # Build quick lookup of minutes where Chrome History saw active navigation on other domains
    hist_domains_by_min: Dict[int, set] = defaultdict(set)
    for hs, he, hdom in hist_visits:
        m_start = hs // 60
        m_end = min(1439, he // 60)
        for m in range(m_start, m_end + 1):
            hist_domains_by_min[m].add(hdom)

    reconciled: List[Dict[str, Any]] = []
    for sec, ev in parsed:
        src = ev.get("source") or "live"
        dom = (ev.get("domain") or "").lower()
        app_low = (ev.get("app_name") or "").lower()
        minute = sec // 60

        # When exact FaceTime CallHistory.storedata exists for this day, drop fragmented window-focus FaceTime ticks
        if has_exact_facetime and app_low == "facetime" and src != "facetime_callhistory":
            continue

        if has_exact_facetime and (ev.get("bg_call_app") or "").lower() == "facetime":
            ev = dict(ev)
            ev["bg_call_app"] = ""

        if src == "live" and dom and ev.get("app_name") == "Google Chrome":
            # Check +-2 min window in chrome_history: if user was actively browsing DIFFERENT domains
            # while live never recorded them (stuck Window 1 bug!), suppress this ghost live tick!
            nearby_hist = set()
            for dm in (-1, 0, 1):
                nearby_hist.update(hist_domains_by_min.get(minute + dm, set()))
            if nearby_hist and dom not in nearby_hist:
                continue

        elif src == "chrome_history" and dom:
            # Skip chrome_history visit if `live` already accurately captured this exact domain in that minute
            if dom in live_domains_by_min.get(minute, set()):
                continue

        reconciled.append(ev)

    return reconciled


def analyze_day(day_str: str) -> Dict[str, Any]:
    raw_events = db.get_events_for_day(day_str)
    events = _reconcile_events(raw_events)
    overrides = db.get_intent_overrides(day_str)
    settings = db.get_all_settings()
    sessions = build_sessions(events, overrides, settings)
    recall_statuses = db.get_recall_statuses(day_str)
    existing_dots = db.list_dots()

    # Totals by intent (use interval union per intent & overall so parallel tracks never exceed clock time)
    def _union_sec(ivs: List[Tuple[int, int]]) -> int:
        if not ivs:
            return 0
        ordered = sorted(ivs)
        total = 0
        cs, ce = ordered[0]
        for s_t, e_t in ordered[1:]:
            if s_t <= ce:
                ce = max(ce, e_t)
            else:
                total += max(0, ce - cs)
                cs, ce = s_t, e_t
        total += max(0, ce - cs)
        return total

    intent_ivs: Dict[str, List[Tuple[int, int]]] = {k: [] for k in INTENT_META}
    all_active_ivs: List[Tuple[int, int]] = []
    for s in sessions:
        iv = (int(s.get("start_sec", 0)), int(s.get("end_sec", 0)))
        if iv[1] > iv[0]:
            intent_ivs.setdefault(s["intent"], []).append(iv)
            if s["intent"] != "idle":
                all_active_ivs.append(iv)

    intent_totals: Dict[str, int] = {k: _union_sec(v) for k, v in intent_ivs.items()}
    active_total = _union_sec(all_active_ivs)
    focus_total = _union_sec(intent_ivs["deep_focus"] + intent_ivs["learning"])
    drift_total = intent_totals["drift"]

    # Longest uninterrupted focus block (consecutive deep_focus/learning sessions)
    longest_focus_sec = 0
    longest_focus_label = ""
    cur_block_sec = 0
    cur_block_start = ""
    cur_block_title = ""
    for s in sessions:
        if s["intent"] in ("deep_focus", "learning"):
            if cur_block_sec == 0:
                cur_block_start = s["start_hhmm"]
                cur_block_title = s["title"]
            cur_block_sec += s["duration_seconds"]
            if cur_block_sec > longest_focus_sec:
                longest_focus_sec = cur_block_sec
                longest_focus_label = f"{cur_block_start} · {cur_block_title[:45]}"
        elif s["duration_seconds"] >= 60:
            cur_block_sec = 0

    # Hourly breakdown (0..23)
    hourly = []
    for h in range(24):
        hourly.append(
            {
                "hour": h,
                "label": f"{h:02d}:00",
                "deep_focus": 0,
                "learning": 0,
                "communication": 0,
                "intentional_rest": 0,
                "drift": 0,
                "idle": 0,
                "total_active": 0,
                "top_title": "",
            }
        )

    hour_top: Dict[int, Dict[str, int]] = defaultdict(lambda: defaultdict(int))
    for s in sessions:
        h = max(0, min(23, int(s.get("hour", 0))))
        intent = s["intent"]
        dur = s["duration_seconds"]
        hourly[h][intent] += dur
        if intent != "idle":
            hourly[h]["total_active"] += dur
            hour_top[h][s["title"]] += dur

    for h in range(24):
        if hour_top[h]:
            hourly[h]["top_title"] = max(hour_top[h].items(), key=lambda x: x[1])[0][:60]

    # Drift incidents
    drift_incidents = detect_drift_incidents(sessions)

    # Context switches per active hour
    non_idle_sessions = [s for s in sessions if s["intent"] != "idle"]
    active_hours = max(0.25, active_total / 3600.0) if active_total > 0 else 0
    switches_per_hour = round(len(non_idle_sessions) / active_hours, 1) if active_hours > 0 else 0

    # Intentionality Score (0-100)
    if active_total == 0:
        intentionality_score = 0
    else:
        intentional_sec = (
            intent_totals["deep_focus"]
            + intent_totals["learning"]
            + int(intent_totals["intentional_rest"] * 0.75)
            + int(intent_totals["communication"] * 0.5)
        )
        base_ratio = intentional_sec / active_total
        drift_penalty = min(0.35, (drift_total / active_total) * 0.9 + len(drift_incidents) * 0.03)
        sustained_bonus = min(0.12, (longest_focus_sec / 3600.0) * 0.12)
        score = int(round(max(0.0, min(1.0, base_ratio - drift_penalty + sustained_bonus)) * 100))
        intentionality_score = score

    # Music × Focus correlation
    music_focus: Dict[str, int] = defaultdict(int)
    music_all: Dict[str, int] = defaultdict(int)
    for s in sessions:
        for track in s.get("media_tracks") or []:
            music_all[track] += s["duration_seconds"]
            if s["intent"] in ("deep_focus", "learning"):
                music_focus[track] += s["duration_seconds"]

    top_music = [
        {
            "track": k,
            "total_min": max(1, round(v / 60)),
            "focus_min": round(music_focus.get(k, 0) / 60),
        }
        for k, v in sorted(music_all.items(), key=lambda x: -x[1])[:5]
    ]

    # Peak focus hour & most fragmented hour
    peak_hour = max(hourly, key=lambda x: x["deep_focus"] + x["learning"]) if active_total > 0 else None
    drift_hour = max(hourly, key=lambda x: x["drift"]) if drift_total > 0 else None

    # Generate concise, actionable Turkish insights (30-second mirror)
    insights: List[Dict[str, str]] = []
    if active_total == 0:
        insights.append(
            {
                "kind": "info",
                "title": "Henüz bu gün için aktivite kaydı yok",
                "detail": "Arka plan takipçisi çalışırken aktivitelerin otomatik toplanır; hemen denemek için Ayarlar'dan Örnek Gün yükleyebilirsin.",
            }
        )
    else:
        if peak_hour and (peak_hour["deep_focus"] + peak_hour["learning"]) >= 300:
            peak_min = round((peak_hour["deep_focus"] + peak_hour["learning"]) / 60)
            insights.append(
                {
                    "kind": "positive",
                    "title": f"En berrak odak saatin: {peak_hour['label']} ({peak_min} dk)",
                    "detail": f"Bu saatte ağırlıklı olarak “{peak_hour['top_title']}” üzerine odaklandın. En uzun kesintisiz bloğun {round(longest_focus_sec / 60)} dakika sürdü.",
                }
            )
        if drift_incidents:
            first = drift_incidents[0]
            rec_txt = f" Tekrar odağa dönmen ~{first['recovery_min']} dk sürdü." if first.get("recovery_min") else ""
            insights.append(
                {
                    "kind": "warning",
                    "title": f"{len(drift_incidents)} kez odak ortasında sapma (drift) yakalandı",
                    "detail": f"Örnek: {first['time']} civarında {first['from_duration_min']} dk “{first['from_title']}” sonrası {first['drift_domain']} tarafına {first['drift_duration_min']} dk kaydın.{rec_txt}",
                }
            )
        elif drift_total > 0 and drift_hour:
            insights.append(
                {
                    "kind": "warning",
                    "title": f"En fazla dağılma saati: {drift_hour['label']} ({round(drift_hour['drift']/60)} dk)",
                    "detail": "Bu saat dilimi genelde zihinsel yorgunluğun başladığı aralık olabilir; kısa gerçek mola vermek sekme gezintisini azaltır.",
                }
            )
        else:
            insights.append(
                {
                    "kind": "positive",
                    "title": "Sapma olmadan çok temiz bir akış",
                    "detail": "Bugün belirgin bir pasif kaydırma / drift bloğu tespit edilmedi.",
                }
            )

        if top_music and top_music[0]["focus_min"] >= 10:
            insights.append(
                {
                    "kind": "music",
                    "title": f"Müzik × Odak eşleşmesi: {top_music[0]['track']}",
                    "detail": f"Bu parça çalarken toplam {top_music[0]['focus_min']} dakika derin odak/öğrenme bloğunda kaldın.",
                }
            )

    # Extract Active Recall Candidates (aggregated by session_key, high-signal only)
    agg: Dict[str, Dict[str, Any]] = {}
    for s in sessions:
        if s["intent"] in ("idle", "drift"):
            continue
        if s["app_name"] in ("Özel / Maskelenmiş", "Finder", "System Settings", "System Preferences"):
            continue
        k = s["session_key"]
        if k not in agg:
            agg[k] = {
                "candidate_key": k,
                "title": s["title"],
                "app_name": s["app_name"],
                "domain": s["domain"],
                "url": s["url"],
                "source_type": s["source_type"],
                "intent": s["intent"],
                "intent_label": s["intent_label"],
                "duration_seconds": 0,
                "first_seen": s["start_hhmm"],
                "suggested_tags": list(s["suggested_tags"]),
                "media_tracks": list(s["media_tracks"]),
            }
        agg[k]["duration_seconds"] += s["duration_seconds"]

    # Filter high-signal candidates (>= 120 sec OR learning video/article >= 60 sec)
    candidates = []
    for k, item in agg.items():
        status = recall_statuses.get(k, "pending")
        min_threshold = 60 if item["source_type"] in ("video", "article") else 180
        if item["duration_seconds"] < min_threshold:
            continue
        # Find related existing dots by shared tags or keyword overlap
        related_dots = _find_related_dots(item["title"], item["suggested_tags"], existing_dots)
        vid = _extract_youtube_video_id(item.get("url", ""))
        item["video_id"] = vid
        item["thumbnail_url"] = f"https://i.ytimg.com/vi/{vid}/mqdefault.jpg" if vid else ""
        item["status"] = status
        item["duration_min"] = max(1, round(item["duration_seconds"] / 60))
        item["recall_prompt"] = _build_recall_prompt(item)
        item["related_dots"] = related_dots[:3]
        candidates.append(item)

    candidates.sort(key=lambda x: (0 if x["status"] == "pending" else 1, -x["duration_seconds"]))
    top_candidates = candidates[:12]

    youtube_analysis = _build_youtube_analysis(sessions)
    topic_overrides = db.get_topic_overrides(day_str)
    ai_story = db.get_ai_story(day_str)
    ai_chapters = ai_story.get("chapters") or []
    timeline = _build_multitrack_timeline(sessions, events, topic_overrides, ai_chapters)
    activity_breakdown = _build_activity_breakdown(intent_totals, active_total)
    day_story = _build_day_story(sessions, timeline["topic_blocks"], active_total, ai_story)
    reflection = db.get_reflection(day_str)

    return {
        "day": day_str,
        "summary": {
            "intentionality_score": intentionality_score,
            "active_seconds": active_total,
            "focus_seconds": focus_total,
            "deep_focus_seconds": intent_totals["deep_focus"],
            "learning_seconds": intent_totals["learning"],
            "communication_seconds": intent_totals["communication"],
            "rest_seconds": intent_totals["intentional_rest"],
            "drift_seconds": drift_total,
            "idle_seconds": intent_totals["idle"],
            "longest_focus_seconds": longest_focus_sec,
            "longest_focus_label": longest_focus_label,
            "drift_count": len(drift_incidents),
            "switches_per_hour": switches_per_hour,
            "session_count": len(non_idle_sessions),
            "pending_recall_count": sum(1 for c in top_candidates if c["status"] == "pending"),
            "youtube_seconds": youtube_analysis["total_seconds"],
        },
        "day_story": day_story,
        "activity_breakdown": activity_breakdown,
        "app_breakdown": timeline["app_breakdown"],
        "timeline": timeline,
        "hourly": hourly,
        "sessions": sessions,
        "drift_incidents": drift_incidents,
        "insights": insights,
        "top_music": top_music,
        "youtube": youtube_analysis,
        "recall_candidates": top_candidates,
        "reflection": reflection,
        "has_demo_data": db.has_demo_data(),
    }


TRACK_COLORS = {
    "youtube": "#ef4444",
    "Visual Studio Code": "#38bdf8",
    "Cursor": "#38bdf8",
    "Xcode": "#38bdf8",
    "Terminal": "#34d399",
    "Obsidian": "#a78bfa",
    "Notion": "#e2e8f0",
    "gemini": "#60a5fa",
    "chatgpt": "#10b981",
    "claude": "#f59e0b",
    "github": "#818cf8",
    "kick": "#22c55e",
    "twitch": "#a855f7",
    "instagram": "#ec4899",
    "x": "#94a3b8",
    "reddit": "#f97316",
    "Google Chrome": "#3b82f6",
    "Safari": "#0ea5e9",
    "WhatsApp": "#22c55e",
    "Slack": "#c084fc",
    "Discord": "#818cf8",
    "Spotify": "#1db954",
    "Preview": "#fbbf24",
    "Figma": "#f472b6",
}


def _intent_to_activity_group(intent: str) -> Tuple[str, str, str]:
    if intent in ("deep_focus", "learning"):
        return ("active_work", "Aktif Çalışma & Öğrenme", "#4ade80")
    if intent == "intentional_rest":
        return ("passive_consumption", "Pasif Tüketim & Dinlenme", "#fbbf24")
    if intent == "communication":
        return ("communication", "İletişim", "#c084fc")
    return ("drift", "Sapma (Drift)", "#f87171")


def _build_activity_breakdown(intent_totals: Dict[str, int], active_total: int) -> List[Dict[str, Any]]:
    denom = max(1, active_total)
    groups = [
        ("active_work", "Aktif Çalışma & Öğrenme", "#4ade80", intent_totals["deep_focus"] + intent_totals["learning"]),
        ("passive_consumption", "Pasif Tüketim & Dinlenme", "#fbbf24", intent_totals["intentional_rest"]),
        ("drift", "Sapma (Drift)", "#f87171", intent_totals["drift"]),
        ("communication", "İletişim", "#c084fc", intent_totals["communication"]),
    ]
    return [
        {
            "key": k,
            "label": label,
            "color": color,
            "seconds": sec,
            "pct": round((sec / denom) * 100) if active_total > 0 else 0,
        }
        for k, label, color, sec in groups
    ]


def _resolve_track(sess: Dict[str, Any]) -> Tuple[str, str, str, str]:
    """Maps a session to a clean Premiere-style horizontal track: (track_id, display_name, kind, color)."""
    d = (sess.get("domain") or "").lower()
    app = (sess.get("app_name") or "Diğer").strip()

    if "youtube.com" in d or "youtu.be" in d or app == "YouTube (Takeout)":
        return ("youtube", "YouTube", "video", TRACK_COLORS["youtube"])
    if "kick.com" in d:
        return ("kick", "Kick", "web", TRACK_COLORS["kick"])
    if "twitch.tv" in d:
        return ("twitch", "Twitch", "web", TRACK_COLORS["twitch"])
    if "instagram.com" in d:
        return ("instagram", "Instagram", "web", TRACK_COLORS["instagram"])
    if "x.com" in d or "twitter.com" in d:
        return ("x", "X (Twitter)", "web", TRACK_COLORS["x"])
    if "gemini.google.com" in d or app.lower() == "gemini":
        return ("gemini", "Gemini", "ai", TRACK_COLORS["gemini"])
    if "chatgpt.com" in d or app.lower() == "chatgpt":
        return ("chatgpt", "ChatGPT", "ai", TRACK_COLORS["chatgpt"])
    if "claude.ai" in d or app.lower() == "claude":
        return ("claude", "Claude", "ai", TRACK_COLORS["claude"])
    if "github.com" in d:
        return ("github", "GitHub", "dev", TRACK_COLORS["github"])
    if "reddit.com" in d:
        return ("reddit", "Reddit", "web", TRACK_COLORS["reddit"])

    color = TRACK_COLORS.get(app)
    if not color:
        # Deterministic pleasant color from app name
        palette = ["#60a5fa", "#34d399", "#a78bfa", "#f472b6", "#fbbf24", "#38bdf8", "#fb923c"]
        color = palette[sum(ord(c) for c in app) % len(palette)]
    kind = "web" if d else "app"
    return (app.lower().replace(" ", "_"), app, kind, color)


def _sec_to_hhmm(sec: int) -> str:
    sec = max(0, min(86399, int(sec)))
    h, rem = divmod(sec, 3600)
    return f"{h:02d}:{rem // 60:02d}"


def _build_macro_blocks(track_id: str, clips: List[Dict[str, Any]], merge_gap_sec: int = 600) -> List[Dict[str, Any]]:
    if not clips:
        return []
    ordered = sorted(clips, key=lambda c: c["start_sec"])
    blocks: List[Dict[str, Any]] = []
    for clip in ordered:
        if blocks and (clip["start_sec"] - blocks[-1]["end_sec"]) <= merge_gap_sec:
            blk = blocks[-1]
            blk["end_sec"] = max(blk["end_sec"], clip["end_sec"])
            blk["end_hhmm"] = _sec_to_hhmm(blk["end_sec"])
            blk["active_seconds"] += clip["duration_seconds"]
            blk["clips"].append(clip)
        else:
            blocks.append(
                {
                    "block_id": f"{track_id}_{len(blocks)}",
                    "track_id": track_id,
                    "start_sec": clip["start_sec"],
                    "end_sec": clip["end_sec"],
                    "start_hhmm": _sec_to_hhmm(clip["start_sec"]),
                    "end_hhmm": _sec_to_hhmm(clip["end_sec"]),
                    "active_seconds": clip["duration_seconds"],
                    "clips": [clip],
                }
            )

    for blk in blocks:
        blk["clip_count"] = len(blk["clips"])
        # Dominant intent & best title for macro block label
        intent_sec: Dict[str, int] = defaultdict(int)
        for c in blk["clips"]:
            intent_sec[c["intent"]] += c["duration_seconds"]
        dom_intent = max(intent_sec.items(), key=lambda x: x[1])[0]
        blk["dominant_intent"] = dom_intent
        blk["dominant_color"] = INTENT_META.get(dom_intent, INTENT_META["idle"])["color"]
        if blk["clip_count"] == 1:
            blk["label"] = blk["clips"][0]["title"]
        else:
            top_clip = max(blk["clips"], key=lambda c: c["duration_seconds"])
            blk["label"] = f"{top_clip['title'][:42]} (+{blk['clip_count'] - 1})"
    return blocks


def _build_spotify_audio_clips(events: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    clips: List[Dict[str, Any]] = []
    for ev in events:
        m_title = (ev.get("media_title") or "").strip()
        if not m_title:
            continue
        m_artist = (ev.get("media_artist") or "").strip()
        label = f"{m_artist} — {m_title}" if m_artist else m_title
        try:
            dt = datetime.fromisoformat(ev["timestamp"])
            s_sec = dt.hour * 3600 + dt.minute * 60 + dt.second
        except Exception:
            continue
        dur = max(5, int(ev.get("duration_seconds", 5)))
        e_sec = min(86400, s_sec + dur)

        if clips and clips[-1]["title"] == label and (s_sec - clips[-1]["end_sec"]) <= 90:
            clips[-1]["end_sec"] = max(clips[-1]["end_sec"], e_sec)
            clips[-1]["end_hhmm"] = _sec_to_hhmm(clips[-1]["end_sec"])
            clips[-1]["duration_seconds"] += dur
        else:
            clips.append(
                {
                    "clip_id": f"spotify_{len(clips)}",
                    "session_key": _session_key("Spotify", "", label),
                    "start_sec": s_sec,
                    "end_sec": e_sec,
                    "start_hhmm": _sec_to_hhmm(s_sec),
                    "end_hhmm": _sec_to_hhmm(e_sec),
                    "duration_seconds": dur,
                    "title": label,
                    "url": "",
                    "thumbnail_url": "",
                    "is_short": False,
                    "intent": "intentional_rest",
                    "intent_group": "passive_consumption",
                    "intent_label": "Müzik (Arka Plan)",
                    "intent_color": "#1db954",
                    "suggested_tags": ["muzik"],
                    "source_type": "music",
                }
            )
    return clips


TOPIC_CATALOG = {
    "gaming": {
        "label": "Oyun Araştırması & Gaming",
        "short": "Oyun",
        "icon": "🎮",
        "color": "#f97316",
        "domains": {
            "steampowered.com", "store.steampowered.com", "store.playstation.com",
            "playstation.com", "ign.com", "metacritic.com", "twitch.tv", "kick.com",
            "howlongtobeat.com", "psprices.com", "gg.deals", "nexusmods.com",
            "epicgames.com", "xbox.com", "nintendo.com", "gamedeveloper.com",
            "op.gg", "u.gg", "tracker.gg", "hltv.org", "faceit.com",
        },
        "keywords": [
            "playstation", "ps4", "ps5", "ps3", "xbox", "nintendo", "steam",
            "oyun", "oyunlar", "game", "games", "gaming", "gameplay", "walkthrough",
            "elden ring", "bloodborne", "dark souls", "god of war", "spider-man",
            "spiderman", "last of us", "red dead", "rdr2", "gta", "cyberpunk",
            "witcher", "fifa", "ea fc", "valorant", "cs2", "counter-strike",
            "league of legends", "minecraft", "hollow knight", "resident evil",
            "zelda", "sekiro", "ghost of tsushima", "uncharted", "horizon",
            "f1 24", "gran turismo", "yayın", "kick", "twitch", "console", "konsol",
        ],
    },
    "shopping": {
        "label": "Alışveriş & Fiyat Karşılaştırma",
        "short": "Alışveriş",
        "icon": "🛍️",
        "color": "#ec4899",
        "domains": {
            "bol.com", "amazon.com", "amazon.nl", "amazon.de", "amazon.com.tr",
            "amazon.co.uk", "trendyol.com", "hepsiburada.com", "n11.com",
            "sahibinden.com", "marktplaats.nl", "coolblue.nl", "mediamarkt.nl",
            "mediamarkt.com.tr", "ikea.com", "ebay.com", "ebay.nl", "aliexpress.com",
            "akakce.com", "cimri.com", "tweakers.net", "vinted.nl", "vinted.com",
            "zara.com", "hm.com", "nike.com", "adidas.com", "decathlon.nl",
            "decathlon.com.tr", "apple.com", "bestbuy.com", "etsy.com",
        },
        "keywords": [
            "fiyat", "price", "satın al", "buy ", "kopen", "winkelwagen",
            "sepet", "cart", "checkout", "sipariş", "indirim", "deal", "kargo",
            "inceleme", "review", "karşılaştırma", "tweedehands", "ikinci el",
        ],
    },
    "coding": {
        "label": "Yazılım & Geliştirme",
        "short": "Yazılım",
        "icon": "💻",
        "color": "#38bdf8",
        "apps": {
            "visual studio code", "code", "cursor", "xcode", "terminal",
            "iterm2", "warp", "ghostty", "pycharm", "intellij idea", "webstorm",
        },
        "domains": {
            "github.com", "gitlab.com", "stackoverflow.com", "developer.mozilla.org",
            "docs.python.org", "react.dev", "npmjs.com", "pypi.org", "vercel.com",
            "cloudflare.com", "leetcode.com", "kaggle.com", "docker.com",
        },
        "keywords": [
            "python", "javascript", "typescript", "react", "swift", "sqlite",
            "github", "api", "docker", "algoritma", "code", "programming",
            "localhost", "debug", "backend", "frontend", "css", "html",
        ],
    },
    "ai": {
        "label": "Yapay Zeka & AI",
        "short": "Yapay Zeka",
        "icon": "✦",
        "color": "#60a5fa",
        "apps": {"gemini", "chatgpt", "claude", "antigravity"},
        "domains": {
            "gemini.google.com", "chatgpt.com", "claude.ai", "perplexity.ai",
            "aistudio.google.com", "openai.com", "anthropic.com", "huggingface.co",
            "arxiv.org", "notebooklm.google.com",
        },
        "keywords": [
            "gemini", "chatgpt", "claude", "openai", "anthropic", "llm",
            "yapay zeka", "machine learning", "deep learning", "neural", "prompt",
        ],
    },
    "study": {
        "label": "Ders, Okuma & Araştırma",
        "short": "Öğrenme",
        "icon": "📚",
        "color": "#4ade80",
        "apps": {"obsidian", "notion", "anki", "preview", "zotero", "goodnotes", "pages"},
        "domains": {
            "wikipedia.org", "en.wikipedia.org", "tr.wikipedia.org",
            "scholar.google.com", "coursera.org", "udemy.com", "khanacademy.org",
            "edx.org", "mit.edu", "stanford.edu", "medium.com", "substack.com",
            "fs.blog", "waitbutwhy.com", "lesswrong.com", "news.ycombinator.com",
            "docs.google.com", "drive.google.com", "canvas", "brightspace",
        },
        "keywords": [
            "ders", "lecture", "course", "tutorial", "explained", "konu anlatımı",
            "matematik", "math", "linear algebra", "calculus", "fizik", "physics",
            "psikoloji", "felsefe", "tarih", "nörobilim", "neuroscience",
            "active recall", "second brain", "kitap", "makale", "sınav", "ödev",
            "3blue1brown", "veritasium", "huberman",
        ],
    },
    "social": {
        "label": "Sosyal Medya",
        "short": "Sosyal",
        "icon": "💬",
        "color": "#a855f7",
        "domains": {
            "instagram.com", "x.com", "twitter.com", "tiktok.com", "reddit.com",
            "eksisozluk.com", "facebook.com", "threads.net", "linkedin.com",
            "pinterest.com", "tumblr.com",
        },
        "keywords": ["instagram", "reels", "tiktok", "reddit", "twitter", "ekşi"],
    },
    "video": {
        "label": "YouTube & Video",
        "short": "Video",
        "icon": "▶",
        "color": "#ef4444",
        "domains": {
            "youtube.com", "youtu.be", "netflix.com", "primevideo.com",
            "disneyplus.com", "vimeo.com", "blutv.com", "mubi.com",
        },
        "keywords": ["youtube", "netflix", "dizi", "film", "podcast", "belgesel"],
    },
    "communication": {
        "label": "İletişim & Mesajlaşma",
        "short": "İletişim",
        "icon": "✉️",
        "color": "#c084fc",
        "apps": {"whatsapp", "slack", "messages", "telegram", "discord", "mail", "spark", "zoom", "zoom.us", "facetime"},
        "domains": {"mail.google.com", "web.whatsapp.com", "slack.com", "discord.com", "outlook.live.com", "calendar.google.com"},
        "keywords": ["gmail", "whatsapp", "slack", "mail", "calendar", "takvim"],
    },
    "music": {
        "label": "Müzik & Dinleme",
        "short": "Müzik",
        "icon": "♪",
        "color": "#1db954",
        "apps": {"spotify", "apple music", "music"},
        "domains": {"open.spotify.com", "music.youtube.com", "soundcloud.com"},
        "keywords": ["spotify", "playlist", "lofi", "lo-fi", "album"],
    },
    "web": {
        "label": "Web Araştırması & Gezinti",
        "short": "Web",
        "icon": "🌐",
        "color": "#64748b",
        "domains": set(),
        "keywords": [],
    },
}

STOPWORDS = {
    "google", "chrome", "youtube", "amazon", "bol", "com", "www", "http", "https",
    "search", "watch", "home", "page", "index", "login", "sign", "account", "new",
    "tab", "the", "and", "for", "with", "from", "this", "that", "your", "you",
    "are", "was", "have", "best", "top", "how", "what", "why", "all", "more",
    "free", "online", "official", "site", "store", "shop", "buy", "price", "nedir",
    "nasıl", "için", "ile", "bir", "olan", "veya", "daha", "sonra", "kadar", "gibi",
    "en", "de", "da", "tr", "nl", "uk", "org", "net", "app", "web", "kopen", "het",
    "een", "van", "voor", "met", "aan", "bij", "op", "in", "of", "to", "on", "at",
    "by", "is", "it", "be", "as", "or", "an", "no", "not", "out", "can", "will",
    "macos", "geçmişi", "anasayfa", "video", "shorts", "reels", "instagram", "reddit",
    "kick", "twitch", "twitter", "gemini", "claude", "chatgpt", "finder", "system",
    "settings", "terminal", "visual", "studio", "code", "profile", "results",
}


def _extract_subject_tokens(title: str, domain: str = "") -> List[str]:
    clean = _clean_title(title or "")
    raw_tokens = re.findall(r"[A-Za-zçğıöşüÇĞİÖŞÜ0-9][A-Za-zçğıöşüÇĞİÖŞÜ0-9\-+]{1,24}", clean)
    result: List[str] = []
    seen = set()
    for tok in raw_tokens:
        low = tok.lower()
        # Keep short meaningful codes like ps4, ps5, ai, ml, f1, cs2, c++
        if len(low) < 3 and low not in ("ai", "ml", "f1", "go", "c++", "js", "ts", "ui", "ux"):
            continue
        if low in STOPWORDS or low.isdigit():
            continue
        if low not in seen:
            seen.add(low)
            result.append(tok)
    return result


def _classify_session_topic(sess: Dict[str, Any]) -> Tuple[str, str, str, str]:
    """Returns (topic_id, label, color, icon). Prioritizes semantic content over container!"""
    app = (sess.get("app_name") or "").strip().lower()
    domain = (sess.get("domain") or "").strip().lower()
    title = (sess.get("title") or "").strip().lower()
    url = (sess.get("url") or "").strip().lower()
    combined = f"{title} {url}"

    # 1. Semantic keyword match FIRST for gaming (so PS4 on bol.com + Amazon + YouTube all unify as gaming!)
    if any(kw in combined for kw in TOPIC_CATALOG["gaming"]["keywords"]) or any(d in domain for d in TOPIC_CATALOG["gaming"]["domains"]):
        t = TOPIC_CATALOG["gaming"]
        return ("gaming", t["label"], t["color"], t["icon"])

    # 2. Study / learning content even inside YouTube/Chrome
    if any(kw in combined for kw in TOPIC_CATALOG["study"]["keywords"]):
        t = TOPIC_CATALOG["study"]
        return ("study", t["label"], t["color"], t["icon"])

    # 3. Coding content even inside YouTube/Chrome
    if app in TOPIC_CATALOG["coding"]["apps"] or any(d in domain for d in TOPIC_CATALOG["coding"]["domains"]) or any(kw in combined for kw in TOPIC_CATALOG["coding"]["keywords"]):
        t = TOPIC_CATALOG["coding"]
        return ("coding", t["label"], t["color"], t["icon"])

    # 4. AI apps & sites
    if app in TOPIC_CATALOG["ai"]["apps"] or any(d in domain for d in TOPIC_CATALOG["ai"]["domains"]):
        t = TOPIC_CATALOG["ai"]
        return ("ai", t["label"], t["color"], t["icon"])

    # 5. Shopping sites & shopping keywords
    if any(d in domain for d in TOPIC_CATALOG["shopping"]["domains"]) or any(kw in combined for kw in TOPIC_CATALOG["shopping"]["keywords"]):
        t = TOPIC_CATALOG["shopping"]
        return ("shopping", t["label"], t["color"], t["icon"])

    # 6. Study apps & domains
    if app in TOPIC_CATALOG["study"]["apps"] or any(d in domain for d in TOPIC_CATALOG["study"]["domains"]):
        t = TOPIC_CATALOG["study"]
        return ("study", t["label"], t["color"], t["icon"])

    # 7. Social media
    if any(d in domain for d in TOPIC_CATALOG["social"]["domains"]):
        t = TOPIC_CATALOG["social"]
        return ("social", t["label"], t["color"], t["icon"])

    # 8. Communication
    if app in TOPIC_CATALOG["communication"]["apps"] or any(d in domain for d in TOPIC_CATALOG["communication"]["domains"]):
        t = TOPIC_CATALOG["communication"]
        return ("communication", t["label"], t["color"], t["icon"])

    # 9. Music
    if app in TOPIC_CATALOG["music"]["apps"] or any(d in domain for d in TOPIC_CATALOG["music"]["domains"]):
        t = TOPIC_CATALOG["music"]
        return ("music", t["label"], t["color"], t["icon"])

    # 10. General Video (YouTube, Netflix, etc.)
    if any(d in domain for d in TOPIC_CATALOG["video"]["domains"]) or app == "youtube (takeout)":
        t = TOPIC_CATALOG["video"]
        return ("video", t["label"], t["color"], t["icon"])

    t = TOPIC_CATALOG["web"]
    return ("web", t["label"], t["color"], t["icon"])


def _build_topic_blocks(
    clips: List[Dict[str, Any]],
    topic_overrides: Optional[Dict[str, Dict[str, str]]] = None,
) -> List[Dict[str, Any]]:
    """Groups chronological cross-app/cross-site clips into coherent colored Story / Topic Blocks."""
    if not clips:
        return []
    overrides = topic_overrides or {}
    ordered = sorted(clips, key=lambda c: c["start_sec"])

    # Step 1: initial grouping by topic coherence OR shared subject keyword within 8 min gap
    groups: List[Dict[str, Any]] = []
    for clip in ordered:
        c_topic = clip["topic_id"]
        c_tokens = set(t.lower() for t in clip.get("subject_tokens") or [])
        is_brief_search = c_topic == "web" and clip["duration_seconds"] <= 120

        if groups:
            prev = groups[-1]
            gap = clip["start_sec"] - prev["end_sec"]
            shared_kw = c_tokens.intersection(prev["token_set"])
            same_topic = c_topic == prev["topic_id"]

            # Bridge shopping + gaming or video + shopping if they share a product/game keyword!
            can_merge = False
            if gap <= 480:
                if same_topic:
                    can_merge = True
                elif shared_kw and gap <= 420:
                    can_merge = True
                elif is_brief_search and gap <= 120:
                    can_merge = True

            if can_merge:
                prev["end_sec"] = max(prev["end_sec"], clip["end_sec"])
                prev["clips"].append(clip)
                prev["topic_secs"][c_topic] += clip["duration_seconds"]
                prev["token_set"].update(c_tokens)
                continue

        groups.append(
            {
                "start_sec": clip["start_sec"],
                "end_sec": clip["end_sec"],
                "topic_id": c_topic,
                "topic_secs": defaultdict(int, {c_topic: clip["duration_seconds"]}),
                "token_set": set(c_tokens),
                "clips": [clip],
            }
        )

    # Step 2: Absorb tiny blips (< 2 min) & re-merge adjacent same-topic blocks so Story Track has ~10-20 readable chapters!
    def _merge_group_into(dst: Dict[str, Any], src: Dict[str, Any]) -> None:
        dst["start_sec"] = min(dst["start_sec"], src["start_sec"])
        dst["end_sec"] = max(dst["end_sec"], src["end_sec"])
        dst["clips"].extend(src["clips"])
        for k, v in src["topic_secs"].items():
            dst["topic_secs"][k] += v
        dst["token_set"].update(src["token_set"])
        # Recompute dominant non-web topic
        non_web = {k: v for k, v in dst["topic_secs"].items() if k != "web"}
        dst["topic_id"] = (
            max(non_web.items(), key=lambda x: x[1])[0]
            if non_web
            else max(dst["topic_secs"].items(), key=lambda x: x[1])[0]
        )

    for _ in range(2):
        # 2a. Absorb very short (< 120s) blocks into nearest matching or larger adjacent block within 4 min
        absorbed: List[Dict[str, Any]] = []
        i = 0
        while i < len(groups):
            g = groups[i]
            g_dur = sum(c["duration_seconds"] for c in g["clips"])
            if g_dur < 120 and (absorbed or i + 1 < len(groups)):
                prev = absorbed[-1] if absorbed else None
                nxt = groups[i + 1] if i + 1 < len(groups) else None
                gap_prev = (g["start_sec"] - prev["end_sec"]) if prev else 99999
                gap_nxt = (nxt["start_sec"] - g["end_sec"]) if nxt else 99999
                if prev and gap_prev <= 240 and (not nxt or gap_prev <= gap_nxt):
                    _merge_group_into(prev, g)
                    i += 1
                    continue
                if nxt and gap_nxt <= 240:
                    _merge_group_into(nxt, g)
                    i += 1
                    continue
            absorbed.append(g)
            i += 1

        # 2b. Merge adjacent blocks that now share the same dominant topic within 10 min gap, or overlap heavily
        absorbed.sort(key=lambda x: x["start_sec"])
        coalesced: List[Dict[str, Any]] = []
        for g in absorbed:
            if coalesced:
                prev = coalesced[-1]
                fully_nested = g["start_sec"] >= prev["start_sec"] and g["end_sec"] <= prev["end_sec"]
                same_topic_near = prev["topic_id"] == g["topic_id"] and (g["start_sec"] - prev["end_sec"]) <= 600
                if same_topic_near or fully_nested:
                    _merge_group_into(prev, g)
                    continue
                if g["start_sec"] < prev["end_sec"]:
                    overlap = prev["end_sec"] - g["start_sec"]
                    if overlap > (g["end_sec"] - g["start_sec"]) * 0.5 or (g["start_sec"] - prev["start_sec"]) < 30:
                        _merge_group_into(prev, g)
                        continue
                    prev["end_sec"] = g["start_sec"]
            coalesced.append(g)
        groups = coalesced

    for g in groups:
        g["clips"].sort(key=lambda c: c["start_sec"])

    # Step 3: Name each Topic Block clearly from dominant topic + recurring specific keywords + sites
    blocks: List[Dict[str, Any]] = []
    for idx, g in enumerate(groups):
        # Pick dominant non-web topic if present
        non_web = {k: v for k, v in g["topic_secs"].items() if k != "web"}
        dom_topic = (
            max(non_web.items(), key=lambda x: x[1])[0]
            if non_web
            else max(g["topic_secs"].items(), key=lambda x: x[1])[0]
        )
        meta = TOPIC_CATALOG.get(dom_topic, TOPIC_CATALOG["web"])

        # Count meaningful subject tokens across clips (prefer tokens appearing in >= 2 clips or top clip)
        tok_counts: Dict[str, int] = defaultdict(int)
        tok_display: Dict[str, str] = {}
        for c in g["clips"]:
            seen_in_clip = set()
            for tok in c.get("subject_tokens") or []:
                low = tok.lower()
                if low not in seen_in_clip:
                    seen_in_clip.add(low)
                    tok_counts[low] += 1
                    tok_display.setdefault(low, tok)

        recurring = sorted(
            [(cnt, low) for low, cnt in tok_counts.items() if cnt >= 2],
            key=lambda x: (-x[0], -len(x[1])),
        )

        # Distinct sites/apps touched in this topic block
        sites: List[str] = []
        for c in g["clips"]:
            s_name = c.get("domain") or c.get("app_name") or ""
            if s_name and s_name not in sites:
                sites.append(s_name)

        if recurring:
            top_kws = " / ".join(tok_display[low] for _, low in recurring[:2])
            auto_title = f"{meta['icon']} {meta['short']}: {top_kws}"
        elif len(g["clips"]) == 1:
            auto_title = f"{meta['icon']} {g['clips'][0]['title'][:42]}"
        elif len(sites) >= 2:
            short_sites = ", ".join(s.replace(".com", "").replace(".nl", "") for s in sites[:3])
            auto_title = f"{meta['icon']} {meta['label']} ({short_sites})"
        else:
            top_clip = max(g["clips"], key=lambda c: c["duration_seconds"])
            auto_title = f"{meta['icon']} {meta['short']}: {top_clip['title'][:34]}"

        # Union active seconds inside this topic block
        ivs = sorted((c["start_sec"], c["end_sec"]) for c in g["clips"] if c["end_sec"] > c["start_sec"])
        active_sec = 0
        if ivs:
            cs, ce = ivs[0]
            for st, et in ivs[1:]:
                if st <= ce:
                    ce = max(ce, et)
                else:
                    active_sec += ce - cs
                    cs, ce = st, et
            active_sec += ce - cs

        block_key = f"topic_{g['start_sec']}_{dom_topic}"
        ov = overrides.get(block_key)
        final_title = ov["title"] if ov and ov.get("title") else auto_title
        final_color = ov["color"] if ov and ov.get("color") else meta["color"]

        blocks.append(
            {
                "block_id": block_key,
                "block_key": block_key,
                "topic_id": dom_topic,
                "topic_label": meta["label"],
                "icon": meta["icon"],
                "label": final_title,
                "color": final_color,
                "start_sec": g["start_sec"],
                "end_sec": g["end_sec"],
                "start_hhmm": _sec_to_hhmm(g["start_sec"]),
                "end_hhmm": _sec_to_hhmm(g["end_sec"]),
                "active_seconds": max(15, active_sec),
                "clip_count": len(g["clips"]),
                "sites": sites[:5],
                "clips": g["clips"],
            }
        )

    return blocks


def _hhmm_to_sec(hhmm: str) -> int:
    try:
        parts = str(hhmm).strip().split(":")
        h = max(0, min(23, int(parts[0])))
        m = max(0, min(59, int(parts[1]))) if len(parts) > 1 else 0
        return h * 3600 + m * 60
    except Exception:
        return 0


def _hydrate_ai_chapters(
    ai_chapters: List[Dict[str, Any]],
    all_clips: List[Dict[str, Any]],
    topic_overrides: Optional[Dict[str, Dict[str, str]]] = None,
) -> List[Dict[str, Any]]:
    """Turns AI-generated big-picture chapters into full Story Track blocks with matching child clips."""
    overrides = topic_overrides or {}
    ordered_clips = sorted(all_clips, key=lambda c: c["start_sec"])
    blocks: List[Dict[str, Any]] = []

    for idx, ch in enumerate(ai_chapters):
        s_sec = _hhmm_to_sec(ch.get("start_hhmm", "00:00"))
        e_sec = _hhmm_to_sec(ch.get("end_hhmm", "00:00"))
        if e_sec <= s_sec:
            e_sec = min(86399, s_sec + 600)
        cat = (ch.get("category") or "web").strip().lower()
        meta = TOPIC_CATALOG.get(cat, TOPIC_CATALOG["web"])
        color = (ch.get("color") or "").strip() or meta["color"]

        # Collect all real clips whose midpoint or overlap falls in this chapter
        matched = [
            c for c in ordered_clips
            if c["end_sec"] > s_sec - 60 and c["start_sec"] < e_sec + 60
        ]
        if matched:
            s_sec = min(s_sec, matched[0]["start_sec"])
            e_sec = max(e_sec, matched[-1]["end_sec"])

        # Union active seconds
        ivs = sorted((c["start_sec"], c["end_sec"]) for c in matched if c["end_sec"] > c["start_sec"])
        active_sec = 0
        if ivs:
            cs, ce = ivs[0]
            for st, et in ivs[1:]:
                if st <= ce:
                    ce = max(ce, et)
                else:
                    active_sec += ce - cs
                    cs, ce = st, et
            active_sec += ce - cs
        if active_sec <= 0:
            active_sec = max(60, e_sec - s_sec)

        sites: List[str] = []
        for c in matched:
            sn = c.get("domain") or c.get("app_name") or ""
            if sn and sn not in sites:
                sites.append(sn)

        block_key = f"ai_ch_{idx}_{s_sec}"
        ov = overrides.get(block_key)
        title = (ov["title"] if ov and ov.get("title") else (ch.get("title") or meta["label"])).strip()
        summary = (ch.get("summary") or "").strip()

        blocks.append(
            {
                "block_id": block_key,
                "block_key": block_key,
                "topic_id": cat,
                "topic_label": meta["label"],
                "icon": meta["icon"],
                "label": title,
                "summary": summary,
                "color": (ov["color"] if ov and ov.get("color") else color),
                "start_sec": s_sec,
                "end_sec": e_sec,
                "start_hhmm": _sec_to_hhmm(s_sec),
                "end_hhmm": _sec_to_hhmm(e_sec),
                "active_seconds": active_sec,
                "clip_count": len(matched),
                "sites": sites[:6],
                "clips": matched,
                "is_ai": True,
            }
        )

    # Guarantee zero visual overlap on the Story Track
    blocks.sort(key=lambda b: b["start_sec"])
    for i in range(1, len(blocks)):
        if blocks[i]["start_sec"] < blocks[i - 1]["end_sec"]:
            blocks[i - 1]["end_sec"] = max(blocks[i - 1]["start_sec"] + 60, blocks[i]["start_sec"])
            blocks[i - 1]["end_hhmm"] = _sec_to_hhmm(blocks[i - 1]["end_sec"])
            if blocks[i]["start_sec"] < blocks[i - 1]["end_sec"]:
                blocks[i]["start_sec"] = blocks[i - 1]["end_sec"]
                blocks[i]["start_hhmm"] = _sec_to_hhmm(blocks[i]["start_sec"])
    return blocks


def _build_big_picture_chapters(
    clips: List[Dict[str, Any]],
    topic_overrides: Optional[Dict[str, Dict[str, str]]] = None,
) -> List[Dict[str, Any]]:
    """Groups the whole day into 5-12 BIG natural time-session chapters (no tiny 2-min clutter!)."""
    if not clips:
        return []
    overrides = topic_overrides or {}
    ordered = sorted(clips, key=lambda c: c["start_sec"])

    # Step 1: Natural time-session clustering (merge anything within 20 min gap into a big session)
    sessions_raw: List[Dict[str, Any]] = []
    for c in ordered:
        if sessions_raw and (c["start_sec"] - sessions_raw[-1]["end_sec"]) <= 1200:
            sess = sessions_raw[-1]
            sess["end_sec"] = max(sess["end_sec"], c["end_sec"])
            sess["clips"].append(c)
        else:
            sessions_raw.append(
                {
                    "start_sec": c["start_sec"],
                    "end_sec": c["end_sec"],
                    "clips": [c],
                }
            )

    # Step 1b: Absorb tiny micro-sessions (< 4 min) into nearest neighbor within 35 min
    if len(sessions_raw) > 1:
        cleaned_raw: List[Dict[str, Any]] = []
        i = 0
        while i < len(sessions_raw):
            s = sessions_raw[i]
            s_span = s["end_sec"] - s["start_sec"]
            if s_span < 240 and (cleaned_raw or i + 1 < len(sessions_raw)):
                prev = cleaned_raw[-1] if cleaned_raw else None
                nxt = sessions_raw[i + 1] if i + 1 < len(sessions_raw) else None
                gp = (s["start_sec"] - prev["end_sec"]) if prev else 99999
                gn = (nxt["start_sec"] - s["end_sec"]) if nxt else 99999
                if prev and gp <= 2100 and (not nxt or gp <= gn):
                    prev["end_sec"] = max(prev["end_sec"], s["end_sec"])
                    prev["clips"].extend(s["clips"])
                    i += 1
                    continue
                if nxt and gn <= 2100:
                    nxt["start_sec"] = min(nxt["start_sec"], s["start_sec"])
                    nxt["clips"] = s["clips"] + nxt["clips"]
                    i += 1
                    continue
            cleaned_raw.append(s)
            i += 1
        sessions_raw = cleaned_raw

    # Step 2: Only split a very long session (> 75 min) if there's a clear major topic shift (> 15 min each side)
    final_groups: List[Dict[str, Any]] = []
    for sess in sessions_raw:
        span_sec = sess["end_sec"] - sess["start_sec"]
        if span_sec <= 4500 or len(sess["clips"]) < 4:
            final_groups.append(sess)
            continue

        # Try sub-grouping by topic with high absorption threshold (min 12 min per chapter)
        sub_blocks = _build_topic_blocks(sess["clips"], None)
        merged_subs: List[Dict[str, Any]] = []
        for sb in sub_blocks:
            if merged_subs and (sb["active_seconds"] < 720 or sb["topic_id"] == merged_subs[-1]["topic_id"]):
                prev = merged_subs[-1]
                prev["end_sec"] = max(prev["end_sec"], sb["end_sec"])
                prev["clips"].extend(sb["clips"])
                prev["active_seconds"] += sb["active_seconds"]
            else:
                merged_subs.append(
                    {
                        "start_sec": sb["start_sec"],
                        "end_sec": sb["end_sec"],
                        "clips": list(sb["clips"]),
                        "topic_id": sb["topic_id"],
                        "active_seconds": sb["active_seconds"],
                    }
                )
        # If first sub-block itself was tiny, merge it forward
        if len(merged_subs) > 1 and merged_subs[0]["active_seconds"] < 600:
            merged_subs[1]["start_sec"] = merged_subs[0]["start_sec"]
            merged_subs[1]["clips"] = merged_subs[0]["clips"] + merged_subs[1]["clips"]
            merged_subs.pop(0)
        final_groups.extend(merged_subs)

    # Step 3: Build clean labeled big-picture chapters
    blocks: List[Dict[str, Any]] = []
    for g in final_groups:
        g_clips = sorted(g["clips"], key=lambda c: c["start_sec"])
        topic_secs: Dict[str, int] = defaultdict(int)
        tok_counts: Dict[str, int] = defaultdict(int)
        tok_display: Dict[str, str] = {}
        sites: List[str] = []

        for c in g_clips:
            topic_secs[c["topic_id"]] += c["duration_seconds"]
            sn = c.get("domain") or c.get("app_name") or ""
            if sn and sn not in sites:
                sites.append(sn)
            seen_c = set()
            for tok in c.get("subject_tokens") or []:
                low = tok.lower()
                if low not in seen_c:
                    seen_c.add(low)
                    tok_counts[low] += 1
                    tok_display.setdefault(low, tok)

        non_web = {k: v for k, v in topic_secs.items() if k != "web"}
        dom_topic = (
            max(non_web.items(), key=lambda x: x[1])[0]
            if non_web
            else max(topic_secs.items(), key=lambda x: x[1])[0]
        )
        meta = TOPIC_CATALOG.get(dom_topic, TOPIC_CATALOG["web"])

        recurring = sorted(
            [(cnt, low) for low, cnt in tok_counts.items() if cnt >= 2],
            key=lambda x: (-x[0], -len(x[1])),
        )

        if recurring:
            kws = " / ".join(tok_display[low] for _, low in recurring[:2])
            auto_title = f"{meta['icon']} {meta['short']}: {kws}"
        elif len(g_clips) == 1:
            auto_title = f"{meta['icon']} {g_clips[0]['title'][:42]}"
        else:
            top_clip = max(g_clips, key=lambda c: c["duration_seconds"])
            auto_title = f"{meta['icon']} {meta['short']}: {top_clip['title'][:36]}"

        ivs = sorted((c["start_sec"], c["end_sec"]) for c in g_clips if c["end_sec"] > c["start_sec"])
        active_sec = 0
        if ivs:
            cs, ce = ivs[0]
            for st, et in ivs[1:]:
                if st <= ce:
                    ce = max(ce, et)
                else:
                    active_sec += ce - cs
                    cs, ce = st, et
            active_sec += ce - cs

        block_key = f"big_{g['start_sec']}_{dom_topic}"
        ov = overrides.get(block_key)
        blocks.append(
            {
                "block_id": block_key,
                "block_key": block_key,
                "topic_id": dom_topic,
                "topic_label": meta["label"],
                "icon": meta["icon"],
                "label": ov["title"] if ov and ov.get("title") else auto_title,
                "summary": "",
                "color": ov["color"] if ov and ov.get("color") else meta["color"],
                "start_sec": g["start_sec"],
                "end_sec": g["end_sec"],
                "start_hhmm": _sec_to_hhmm(g["start_sec"]),
                "end_hhmm": _sec_to_hhmm(g["end_sec"]),
                "active_seconds": max(30, active_sec),
                "clip_count": len(g_clips),
                "sites": sites[:6],
                "clips": g_clips,
                "is_ai": False,
            }
        )
    return blocks


def _fmt_dur_tr(sec: int) -> str:
    mins = max(1, round(sec / 60))
    if mins < 60:
        return f"{mins} dk"
    h, m = divmod(mins, 60)
    return f"{h} sa {m} dk" if m else f"{h} sa"


def _build_day_story(
    sessions: List[Dict[str, Any]],
    topic_blocks: List[Dict[str, Any]],
    active_total: int,
    ai_story: Dict[str, Any],
) -> Dict[str, Any]:
    """Builds the top-level, ultra-readable Daily Story:
    - First & last active time on computer
    - Total active screen time
    - Offline intervals (>= 30 min gaps between first & last active)
    - Content-first attention breakdown (what you actually spent time on, NOT just 'Chrome 3h')
    - Clean 2-3 sentence daily narrative
    """
    non_idle = [s for s in sessions if s["intent"] != "idle" and s.get("end_sec", 0) > s.get("start_sec", 0)]
    if not non_idle:
        return {
            "first_active_hhmm": "",
            "last_active_hhmm": "",
            "total_screen_seconds": 0,
            "total_offline_seconds": 0,
            "offline_gaps": [],
            "attention_topics": [],
            "narrative": "Bu gün için henüz bilgisayar aktivitesi kaydedilmedi.",
            "is_ai": False,
        }

    # Merge all active intervals to find exact start, end, and offline gaps >= 30 min
    ivs = sorted((int(s["start_sec"]), int(s["end_sec"])) for s in non_idle)
    merged_ivs: List[Tuple[int, int]] = []
    for st, et in ivs:
        if merged_ivs and st <= merged_ivs[-1][1] + 60:
            merged_ivs[-1] = (merged_ivs[-1][0], max(merged_ivs[-1][1], et))
        else:
            merged_ivs.append((st, et))

    first_sec = merged_ivs[0][0]
    last_sec = merged_ivs[-1][1]
    first_hhmm = _sec_to_hhmm(first_sec)
    last_hhmm = _sec_to_hhmm(last_sec)

    offline_gaps: List[Dict[str, Any]] = []
    total_offline = 0
    for i in range(1, len(merged_ivs)):
        gap_start = merged_ivs[i - 1][1]
        gap_end = merged_ivs[i][0]
        gap_dur = gap_end - gap_start
        if gap_dur >= 1800:  # >= 30 min offline interval
            total_offline += gap_dur
            offline_gaps.append(
                {
                    "start_hhmm": _sec_to_hhmm(gap_start),
                    "end_hhmm": _sec_to_hhmm(gap_end),
                    "duration_seconds": gap_dur,
                }
            )

    # Content-first Attention Topics (AI-provided if available, else rolled up from big-picture topic_blocks)
    ai_topics = ai_story.get("attention_topics") or []
    attention_topics: List[Dict[str, Any]] = []

    if ai_topics:
        tot_t = max(1, sum(max(60, int(t.get("minutes", 1)) * 60) for t in ai_topics))
        for t in ai_topics[:8]:
            sec = max(60, int(t.get("minutes", 1)) * 60)
            cat = (t.get("category") or "web").strip().lower()
            meta = TOPIC_CATALOG.get(cat, TOPIC_CATALOG["web"])
            attention_topics.append(
                {
                    "title": str(t.get("title") or meta["label"]).strip(),
                    "icon": str(t.get("icon") or meta["icon"]).strip(),
                    "color": meta["color"],
                    "category": cat,
                    "seconds": sec,
                    "pct": round((sec / tot_t) * 100),
                    "detail": str(t.get("detail") or "").strip(),
                    "block_key": "",
                }
            )
    else:
        # Roll up big-picture topic_blocks cleanly (skip tiny <3 min unless few blocks)
        meaningful = [b for b in topic_blocks if b["active_seconds"] >= 180] or topic_blocks
        tot_b = max(1, sum(b["active_seconds"] for b in meaningful))
        sorted_b = sorted(meaningful, key=lambda b: -b["active_seconds"])
        for b in sorted_b[:7]:
            sites_str = ", ".join(b.get("sites") or [])
            clean_lbl = b["label"]
            if b.get("icon") and clean_lbl.startswith(b["icon"]):
                clean_lbl = clean_lbl[len(b["icon"]):].strip()
            attention_topics.append(
                {
                    "title": clean_lbl,
                    "icon": b.get("icon") or "•",
                    "color": b.get("color") or "#60a5fa",
                    "category": b.get("topic_id") or "web",
                    "seconds": b["active_seconds"],
                    "pct": round((b["active_seconds"] / tot_b) * 100),
                    "detail": f"{b['start_hhmm']}–{b['end_hhmm']}" + (f" · {sites_str}" if sites_str else ""),
                    "block_key": b["block_key"],
                }
            )

    # Narrative (AI-written if available, else clean auto-synthesized Turkish summary)
    narrative = (ai_story.get("narrative") or "").strip()
    is_ai = bool(ai_story.get("chapters"))
    if not narrative:
        top_parts = [f"{t['title']} ({_fmt_dur_tr(t['seconds'])})" for t in attention_topics[:3]]
        top_str = ", ".join(top_parts) if top_parts else "çeşitli aktiviteler"
        if offline_gaps:
            biggest_gap = max(offline_gaps, key=lambda g: g["duration_seconds"])
            gap_str = f" En uzun offline aralığın {biggest_gap['start_hhmm']}–{biggest_gap['end_hhmm']} arası ({_fmt_dur_tr(biggest_gap['duration_seconds'])})."
        else:
            gap_str = ""
        narrative = (
            f"Bilgisayar başında {first_hhmm}’te başlayıp {last_hhmm}’e kadar toplam {_fmt_dur_tr(active_total)} geçirdin."
            f"{gap_str} Dikkatini en çok şu konular aldı: {top_str}."
        )

    return {
        "first_active_hhmm": first_hhmm,
        "last_active_hhmm": last_hhmm,
        "total_screen_seconds": active_total,
        "total_offline_seconds": total_offline,
        "offline_gaps": offline_gaps,
        "attention_topics": attention_topics,
        "narrative": narrative,
        "is_ai": is_ai,
    }


def _build_multitrack_timeline(
    sessions: List[Dict[str, Any]],
    events: List[Dict[str, Any]],
    topic_overrides: Optional[Dict[str, Dict[str, str]]] = None,
    ai_chapters: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    non_idle = [s for s in sessions if s["intent"] != "idle"]
    tracks_map: Dict[str, Dict[str, Any]] = {}
    all_clips: List[Dict[str, Any]] = []
    activity_tracks_map: Dict[str, Dict[str, Any]] = {
        "active_work": {"track_id": "active_work", "name": "Aktif Çalışma & Öğrenme", "kind": "activity", "color": "#4ade80", "total_seconds": 0, "clips": []},
        "passive_consumption": {"track_id": "passive_consumption", "name": "Pasif Tüketim & Dinlenme", "kind": "activity", "color": "#fbbf24", "total_seconds": 0, "clips": []},
        "communication": {"track_id": "communication", "name": "İletişim", "kind": "activity", "color": "#c084fc", "total_seconds": 0, "clips": []},
        "drift": {"track_id": "drift", "name": "Sapma (Drift)", "kind": "activity", "color": "#f87171", "total_seconds": 0, "clips": []},
    }

    min_sec = 86400
    max_sec = 0

    for idx, s in enumerate(non_idle):
        s_sec = int(s.get("start_sec", 0))
        e_sec = int(s.get("end_sec", s_sec + s["duration_seconds"]))
        min_sec = min(min_sec, s_sec)
        max_sec = max(max_sec, e_sec)

        t_id, t_name, t_kind, t_color = _resolve_track(s)
        act_key, _, _ = _intent_to_activity_group(s["intent"])
        topic_id, topic_label, topic_color, topic_icon = _classify_session_topic(s)
        subject_tokens = _extract_subject_tokens(s["title"], s.get("domain", ""))
        vid = _extract_youtube_video_id(s.get("url", ""))
        is_short = "/shorts/" in (s.get("url") or "").lower()

        clip = {
            "clip_id": f"{t_id}_{idx}",
            "session_key": s["session_key"],
            "start_sec": s_sec,
            "end_sec": e_sec,
            "start_hhmm": s["start_hhmm"],
            "end_hhmm": s["end_hhmm"],
            "duration_seconds": int(s["duration_seconds"]),
            "title": s["title"],
            "app_name": s["app_name"],
            "domain": s["domain"],
            "url": s.get("url", ""),
            "video_id": vid,
            "thumbnail_url": f"https://i.ytimg.com/vi/{vid}/mqdefault.jpg" if vid else "",
            "is_short": is_short,
            "intent": s["intent"],
            "intent_group": act_key,
            "intent_label": s["intent_label"],
            "intent_color": s["intent_color"],
            "topic_id": topic_id,
            "topic_label": topic_label,
            "topic_color": topic_color,
            "topic_icon": topic_icon,
            "subject_tokens": subject_tokens,
            "suggested_tags": s.get("suggested_tags", []),
            "source_type": s.get("source_type", "note"),
        }
        all_clips.append(clip)

        if t_id not in tracks_map:
            tracks_map[t_id] = {
                "track_id": t_id,
                "name": t_name,
                "kind": t_kind,
                "color": t_color,
                "total_seconds": 0,
                "clips": [],
            }
        tracks_map[t_id]["total_seconds"] += clip["duration_seconds"]
        tracks_map[t_id]["clips"].append(clip)

        activity_tracks_map[act_key]["total_seconds"] += clip["duration_seconds"]
        activity_tracks_map[act_key]["clips"].append(clip)

    # Inject background active calls (FaceTime, Zoom, Discord, WhatsApp detected via pmset assertions!)
    # directly onto their own parallel Premiere track so background calls NEVER leave empty gaps!
    bg_call_clips_by_app: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for ev in events:
        bg_app = (ev.get("bg_call_app") or "").strip()
        if not bg_app:
            continue
        try:
            dt = datetime.fromisoformat(ev["timestamp"])
            s_sec = dt.hour * 3600 + dt.minute * 60 + dt.second
        except Exception:
            continue
        dur = max(5, int(ev.get("duration_seconds", 5)))
        e_sec = min(86400, s_sec + dur)
        min_sec = min(min_sec, s_sec)
        max_sec = max(max_sec, e_sec)
        blist = bg_call_clips_by_app[bg_app]
        if blist and (s_sec - blist[-1]["end_sec"]) <= 120:
            blist[-1]["end_sec"] = max(blist[-1]["end_sec"], e_sec)
            blist[-1]["end_hhmm"] = _sec_to_hhmm(blist[-1]["end_sec"])
            blist[-1]["duration_seconds"] = blist[-1]["end_sec"] - blist[-1]["start_sec"]
        else:
            blist.append(
                {
                    "clip_id": f"bgcall_{bg_app.lower()}_{len(blist)}",
                    "session_key": _session_key(bg_app, "", f"{bg_app} (Arka Plan Görüşmesi)"),
                    "start_sec": s_sec,
                    "end_sec": e_sec,
                    "start_hhmm": _sec_to_hhmm(s_sec),
                    "end_hhmm": _sec_to_hhmm(e_sec),
                    "duration_seconds": dur,
                    "title": f"{bg_app} (Görüşme)",
                    "app_name": bg_app,
                    "domain": "",
                    "url": "",
                    "video_id": "",
                    "thumbnail_url": "",
                    "is_short": False,
                    "intent": "communication",
                    "intent_group": "communication",
                    "intent_label": "İletişim (Görüşme)",
                    "intent_color": "#c084fc",
                    "topic_id": "communication",
                    "topic_label": "İletişim & Mesajlaşma",
                    "topic_color": "#c084fc",
                    "topic_icon": "📞",
                    "subject_tokens": [bg_app],
                    "suggested_tags": ["iletisim"],
                    "source_type": "note",
                }
            )

    for bg_app, bclips in bg_call_clips_by_app.items():
        tid = bg_app.lower().replace(" ", "_")
        if tid not in tracks_map:
            tracks_map[tid] = {
                "track_id": tid,
                "name": f"📞 {bg_app}",
                "kind": "app",
                "color": "#c084fc",
                "total_seconds": 0,
                "clips": [],
            }
        tracks_map[tid]["clips"].extend(bclips)

    def _coalesce_track_clips(clips_list: List[Dict[str, Any]], track_id: str) -> List[Dict[str, Any]]:
        """Merges choppy 1-2 min fragments of the SAME video/stream/page/app into ONE solid Premiere clip."""
        if not clips_list:
            return []
        ordered = sorted(clips_list, key=lambda c: c["start_sec"])
        merged_clips: List[Dict[str, Any]] = []
        call_track = track_id in ("facetime", "zoom", "discord", "whatsapp", "microsoft_teams")
        # On streaming/AI/dev/call apps, brief alt-tabs shouldn't chop one continuous session into 20 tiny boxes
        continuous_track = call_track or track_id in (
            "kick", "twitch", "gemini", "chatgpt", "claude",
            "visual_studio_code", "cursor", "terminal", "obsidian", "notion", "spotify",
        )
        for c in ordered:
            cur = dict(c)
            if merged_clips:
                prev = merged_clips[-1]
                gap = cur["start_sec"] - prev["end_sec"]
                same_url = bool(cur.get("url") and prev.get("url") and cur["url"] == prev["url"])
                same_key = cur["session_key"] == prev["session_key"]
                same_video = bool(cur.get("video_id") and prev.get("video_id") and cur["video_id"] == prev["video_id"])
                same_title = (cur.get("title") or "").lower() == (prev.get("title") or "").lower()

                # On FaceTime/Zoom/Discord calls: only bridge quick redials (<= 180s) if exact CallHistory,
                # or up to 15 min for fragmented window-focus records
                is_exact_call = "görüşme" in (cur.get("title") or "").lower() or "görüşme" in (prev.get("title") or "").lower()
                call_gap_limit = 180 if is_exact_call else 900
                if call_track and gap <= call_gap_limit:
                    prev["end_sec"] = max(prev["end_sec"], cur["end_sec"])
                    prev["end_hhmm"] = _sec_to_hhmm(prev["end_sec"])
                    prev["duration_seconds"] = prev["end_sec"] - prev["start_sec"]
                    continue

                # Merge same video/stream/page across alt-tabs up to 20 minutes apart!
                if gap <= 1200 and (same_url or same_key or same_video or same_title):
                    prev["end_sec"] = max(prev["end_sec"], cur["end_sec"])
                    prev["end_hhmm"] = _sec_to_hhmm(prev["end_sec"])
                    prev["duration_seconds"] = prev["end_sec"] - prev["start_sec"]
                    continue

                # On Kick/Twitch/Gemini/VSCode, also merge adjacent clips within 10 min (e.g. kick.com/ -> kick.com/jahrein)
                if continuous_track and gap <= 600:
                    prev["end_sec"] = max(prev["end_sec"], cur["end_sec"])
                    prev["end_hhmm"] = _sec_to_hhmm(prev["end_sec"])
                    prev["duration_seconds"] = prev["end_sec"] - prev["start_sec"]
                    if len(cur.get("title", "")) > len(prev.get("title", "")):
                        prev["title"] = cur["title"]
                        prev["url"] = cur.get("url") or prev.get("url", "")
                    continue

            merged_clips.append(cur)

        # Drop microscopic <12s ghost blips if there are other meaningful clips on the track
        if len(merged_clips) > 1:
            meaningful = [c for c in merged_clips if (c["end_sec"] - c["start_sec"]) >= 12]
            if meaningful:
                merged_clips = meaningful
        return merged_clips

    def _clips_union_sec(clips_list: List[Dict[str, Any]]) -> int:
        ivs = sorted((int(c["start_sec"]), int(c["end_sec"])) for c in clips_list if c["end_sec"] > c["start_sec"])
        if not ivs:
            return 0
        tot = 0
        cs, ce = ivs[0]
        for st, et in ivs[1:]:
            if st <= ce:
                ce = max(ce, et)
            else:
                tot += ce - cs
                cs, ce = st, et
        return tot + (ce - cs)

    coalesced_all_clips: List[Dict[str, Any]] = []
    for t in tracks_map.values():
        # Preserve truthful active time before visual coalescing so total_seconds stays grounded
        raw_active = _clips_union_sec(t["clips"])
        t["clips"] = _coalesce_track_clips(t["clips"], t["track_id"])
        t["total_seconds"] = (
            max(raw_active, _clips_union_sec(t["clips"]))
            if t["track_id"] in ("kick", "twitch", "facetime", "zoom", "discord", "whatsapp")
            else raw_active
        )
        coalesced_all_clips.extend(t["clips"])

    for at in activity_tracks_map.values():
        raw_active = _clips_union_sec(at["clips"])
        at["clips"] = _coalesce_track_clips(at["clips"], at["track_id"])
        at["total_seconds"] = raw_active

    # Sort app/platform tracks by total time descending, keep top 10 cleanest lanes
    sorted_tracks = sorted(tracks_map.values(), key=lambda t: -t["total_seconds"])
    app_total = max(1, sum(t["total_seconds"] for t in sorted_tracks))
    app_breakdown = [
        {
            "track_id": t["track_id"],
            "name": t["name"],
            "kind": t["kind"],
            "color": t["color"],
            "seconds": t["total_seconds"],
            "pct": round((t["total_seconds"] / app_total) * 100),
            "clip_count": len(t["clips"]),
        }
        for t in sorted_tracks[:10]
    ]

    app_tracks = []
    for t in sorted_tracks[:10]:
        if t["track_id"] == "google_chrome":
            # Show BIG clean macro blocks on Chrome (click or zoom deep to inspect individual sites!)
            t["macro_blocks"] = _build_big_picture_chapters(t["clips"], None)
        else:
            t["macro_blocks"] = _build_macro_blocks(t["track_id"], t["clips"], merge_gap_sec=900)
        app_tracks.append(t)

    # Cross-app Master Story Track: prefer AI-segmented big chapters if generated, else clean big-picture macro chapters!
    if ai_chapters:
        topic_blocks = _hydrate_ai_chapters(ai_chapters, coalesced_all_clips, topic_overrides)
    else:
        topic_blocks = _build_big_picture_chapters(coalesced_all_clips, topic_overrides)

    # Parallel Spotify audio track (A1)
    spotify_clips = _build_spotify_audio_clips(events)
    if spotify_clips:
        for sc in spotify_clips:
            min_sec = min(min_sec, sc["start_sec"])
            max_sec = max(max_sec, sc["end_sec"])
        sp_track = {
            "track_id": "spotify_audio",
            "name": "Spotify (Arka Plan)",
            "kind": "audio",
            "color": "#1db954",
            "total_seconds": sum(c["duration_seconds"] for c in spotify_clips),
            "clips": spotify_clips,
            "macro_blocks": _build_macro_blocks("spotify_audio", spotify_clips, merge_gap_sec=300),
        }
        app_tracks.append(sp_track)

    activity_tracks = []
    for key in ("active_work", "passive_consumption", "communication", "drift"):
        at = activity_tracks_map[key]
        if at["total_seconds"] > 0:
            at["macro_blocks"] = _build_macro_blocks(at["track_id"], at["clips"], merge_gap_sec=480)
            activity_tracks.append(at)

    # Snap visible day range cleanly to full hours with small padding
    if min_sec >= max_sec:
        range_start = 8 * 3600
        range_end = 22 * 3600
    else:
        range_start = max(0, (min_sec // 3600) * 3600)
        range_end = min(86400, ((max_sec + 3599) // 3600) * 3600)
        if range_end - range_start < 7200:
            range_end = min(86400, range_start + 7200)

    return {
        "range_start_sec": range_start,
        "range_end_sec": range_end,
        "topic_blocks": topic_blocks,
        "app_tracks": app_tracks,
        "activity_tracks": activity_tracks,
        "app_breakdown": app_breakdown,
    }


def _extract_youtube_video_id(url: str) -> str:
    if not url:
        return ""
    m = re.search(r"(?:v=|/shorts/|youtu\.be/)([A-Za-z0-9_-]{11})", url)
    return m.group(1) if m else ""


def _build_youtube_analysis(sessions: List[Dict[str, Any]]) -> Dict[str, Any]:
    yt_sessions = [
        s for s in sessions
        if "youtube.com" in (s.get("domain") or "").lower() or "youtu.be" in (s.get("domain") or "").lower()
    ]
    total_sec = 0
    learning_sec = 0
    rest_sec = 0
    drift_sec = 0
    shorts_count = 0
    hour_totals: Dict[int, int] = defaultdict(int)
    videos: List[Dict[str, Any]] = []

    for s in yt_sessions:
        dur = int(s.get("duration_seconds", 0))
        total_sec += dur
        h = int(s.get("hour", 0))
        hour_totals[h] += dur

        intent = s.get("intent", "drift")
        if intent in ("learning", "deep_focus"):
            learning_sec += dur
        elif intent == "intentional_rest":
            rest_sec += dur
        else:
            drift_sec += dur

        url = s.get("url") or ""
        is_short = "/shorts/" in url.lower() or "shorts" in (s.get("title") or "").lower()
        if is_short:
            shorts_count += 1
        vid = _extract_youtube_video_id(url)
        is_feed = (not vid) and (not is_short) and url.rstrip("/") in (
            "https://www.youtube.com",
            "https://youtube.com",
            "https://www.youtube.com/feed/subscriptions",
            "",
        )

        videos.append(
            {
                "session_key": s["session_key"],
                "start_hhmm": s["start_hhmm"],
                "end_hhmm": s["end_hhmm"],
                "hour": h,
                "title": s["title"],
                "url": url,
                "video_id": vid,
                "thumbnail_url": f"https://i.ytimg.com/vi/{vid}/mqdefault.jpg" if vid else "",
                "is_short": is_short,
                "is_feed": is_feed,
                "duration_seconds": dur,
                "duration_min": max(1, round(dur / 60)),
                "intent": intent,
                "intent_label": s["intent_label"],
                "intent_color": s["intent_color"],
                "suggested_tags": s.get("suggested_tags", []),
            }
        )

    peak_hour_label = ""
    peak_hour_min = 0
    if hour_totals:
        ph, psec = max(hour_totals.items(), key=lambda x: x[1])
        peak_hour_label = f"{ph:02d}:00–{(ph + 1) % 24:02d}:00"
        peak_hour_min = max(1, round(psec / 60))

    return {
        "total_seconds": total_sec,
        "learning_seconds": learning_sec,
        "rest_seconds": rest_sec,
        "drift_seconds": drift_sec,
        "videos_count": sum(1 for v in videos if not v["is_short"] and not v["is_feed"]),
        "shorts_count": shorts_count,
        "peak_hour_label": peak_hour_label,
        "peak_hour_min": peak_hour_min,
        "videos": videos,
    }


def _build_recall_prompt(item: Dict[str, Any]) -> str:
    st = item.get("source_type")
    if st == "video":
        return "Bu videodan aklında kalan tek ana fikir veya 'aha!' anı neydi?"
    if st == "article":
        return "Bu yazıdan/kaynaktan kendi cümlelerinle çıkaracağın 1 temel ilke nedir?"
    if st == "deep_work":
        return "Bu çalışma bloğunda neyi çözdün veya bir sonraki adımda nereden devam edeceksin?"
    return "Bu oturumdan hafızanda kalmasını istediğin en önemli nokta nedir?"


def _find_related_dots(
    title: str, tags: List[str], existing_dots: List[Dict[str, Any]]
) -> List[Dict[str, Any]]:
    words = set(w for w in re.findall(r"[a-zA-ZçğıöşüÇĞİÖŞÜ0-9]{4,}", title.lower()))
    tag_set = set(tags)
    scored: List[Tuple[int, Dict[str, Any]]] = []
    for d in existing_dots:
        d_tags = set(d.get("tags") or [])
        shared_tags = tag_set.intersection(d_tags)
        d_words = set(w for w in re.findall(r"[a-zA-ZçğıöşüÇĞİÖŞÜ0-9]{4,}", (d.get("title") or "").lower()))
        shared_words = words.intersection(d_words)
        score = len(shared_tags) * 3 + len(shared_words)
        if score > 0:
            scored.append((score, {"id": d["id"], "title": d["title"], "tags": d.get("tags", [])}))
    scored.sort(key=lambda x: -x[0])
    return [x[1] for x in scored]


def _extract_http_error(he: urllib.error.HTTPError) -> str:
    raw = he.read().decode("utf-8", errors="ignore")
    try:
        j = json.loads(raw)
        if isinstance(j, dict):
            err_obj = j.get("error")
            if isinstance(err_obj, dict) and err_obj.get("message"):
                return f"HTTP {he.code}: {err_obj['message']}"
            if isinstance(err_obj, str):
                return f"HTTP {he.code}: {err_obj}"
    except Exception:
        pass
    return f"HTTP {he.code}: {raw[:220] or he.reason}"


def _call_llm(prompt: str, expect_json: bool = False, timeout: int = 30) -> Dict[str, Any]:
    settings = db.get_all_settings()
    provider = (settings.get("ai_provider") or "none").strip()
    api_key = (settings.get("ai_api_key") or "").strip().strip('"').strip("'")
    custom_model = (settings.get("ai_model") or "").strip()

    if provider == "none":
        return {
            "ok": False,
            "error": "Yapay zeka şu an 'Kapalı' durumda. Ayarlar → Opsiyonel AI Analiz Katmanı bölümünden 'Google Gemini API' (veya OpenAI / Ollama) seçip Kaydet'e bas.",
        }
    if provider != "ollama" and not api_key:
        return {
            "ok": False,
            "error": "AI için Ayarlar'dan API anahtarını girip Kaydet'e basmalısın.",
        }

    # Helpful key-format sanity check
    if provider == "gemini" and api_key.startswith("sk-"):
        return {
            "ok": False,
            "error": "Girdiğin anahtar OpenAI ('sk-...') formatında görünüyor. Ayarlar'da Sağlayıcı'yı OpenAI seçmelisin.",
        }
    if provider == "openai" and api_key.startswith("AIza"):
        return {
            "ok": False,
            "error": "Girdiğin anahtar Google Gemini ('AIza...') formatında görünüyor. Ayarlar'da Sağlayıcı'yı Google Gemini seçmelisin.",
        }

    if provider == "gemini":
        is_vertex_express = api_key.startswith("AQ.")
        candidates = (
            [custom_model]
            if custom_model
            else ["gemini-2.5-flash", "gemini-2.0-flash-001", "gemini-2.0-flash", "gemini-1.5-flash"]
        )
        last_err = ""
        for model in candidates:
            if is_vertex_express:
                # Google Vertex AI Express Mode: global endpoint + x-goog-api-key header (avoids URL encoding bugs)
                url = f"https://aiplatform.googleapis.com/v1/publishers/google/models/{model}:generateContent"
            else:
                url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            headers = {
                "Content-Type": "application/json",
                "x-goog-api-key": api_key,
            }
            payload: Dict[str, Any] = {
                "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            }
            if expect_json:
                payload["generationConfig"] = {
                    "responseMimeType": "application/json",
                    "temperature": 0.25,
                }
            req = urllib.request.Request(
                url,
                data=json.dumps(payload).encode("utf-8"),
                headers=headers,
                method="POST",
            )
            try:
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                    cands = data.get("candidates") or []
                    if not cands:
                        return {"ok": False, "error": "Gemini boş yanıt döndürdü."}
                    parts = (cands[0].get("content") or {}).get("parts") or []
                    text = "".join(p.get("text", "") for p in parts if isinstance(p, dict)).strip()
                    if not text:
                        return {"ok": False, "error": "Gemini metin çıktısı üretmedi."}
                    return {"ok": True, "text": text, "model": model}
            except urllib.error.HTTPError as he:
                msg = _extract_http_error(he)
                last_err = msg
                if he.code == 404 and not custom_model:
                    continue
                if he.code in (400, 401, 403) and ("API key" in msg or "API_KEY" in msg or "invalid" in msg.lower()):
                    return {
                        "ok": False,
                        "error": f"Gemini API anahtarı reddedildi ({msg}).",
                    }
                return {"ok": False, "error": f"Gemini hatası ({model}): {msg}"}
            except Exception as exc:
                return {"ok": False, "error": f"Gemini bağlantı hatası: {exc}"}
        return {"ok": False, "error": f"Gemini modeli bulunamadı: {last_err}"}

    if provider == "ollama":
        model = custom_model or "qwen2.5:7b"
        url = "http://127.0.0.1:11434/api/chat"
        payload = {
            "model": model,
            "messages": [{"role": "user", "content": prompt}],
            "stream": False,
        }
        if expect_json:
            payload["format"] = "json"
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=max(timeout, 60)) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                text = ((data.get("message") or {}).get("content") or "").strip()
                if not text:
                    return {"ok": False, "error": "Ollama boş yanıt döndürdü."}
                return {"ok": True, "text": text, "model": f"ollama/{model}"}
        except Exception as exc:
            return {
                "ok": False,
                "error": f"Lokal Ollama sunucusuna (127.0.0.1:11434) bağlanılamadı ({exc}). Ollama kurulu ve çalışıyor olmalı.",
            }

    if provider == "openai":
        model = custom_model or "gpt-4o-mini"
        url = "https://api.openai.com/v1/chat/completions"
        payload = {
            "model": model,
            "messages": [
                {"role": "system", "content": "Kısa, net ve Türkçe yanıt ver."},
                {"role": "user", "content": prompt},
            ],
            "temperature": 0.3 if expect_json else 0.6,
        }
        if expect_json:
            payload["response_format"] = {"type": "json_object"}
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {api_key}",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                text = (data["choices"][0]["message"]["content"] or "").strip()
                return {"ok": True, "text": text, "model": model}
        except urllib.error.HTTPError as he:
            return {"ok": False, "error": f"OpenAI hatası: {_extract_http_error(he)}"}
        except Exception as exc:
            return {"ok": False, "error": f"OpenAI bağlantı hatası: {exc}"}

    return {"ok": False, "error": f"Bilinmeyen sağlayıcı: {provider}"}


def test_ai_connection() -> Dict[str, Any]:
    res = _call_llm("Sadece 'OK' yaz.", expect_json=False, timeout=15)
    if not res.get("ok"):
        return res
    return {"ok": True, "model": res.get("model", ""), "message": f"Bağlantı başarılı! ({res.get('model')})"}


def run_ai_deep_analysis(day_str: str) -> Dict[str, Any]:
    analysis = analyze_day(day_str)
    sessions = [s for s in analysis["sessions"] if s["intent"] != "idle"]
    if not sessions:
        return {"ok": False, "error": "Analiz edilecek yeterli aktivite verisi yok."}

    digest_lines = []
    for s in sessions[:40]:
        dur_m = max(1, round(s["duration_seconds"] / 60))
        digest_lines.append(
            f"- {s['start_hhmm']} ({dur_m} dk) [{s['intent_label']}] {s['app_name']}: {s['title'][:80]}"
        )

    existing_dots = db.list_dots()[:15]
    dot_titles = [f"#{d['id']} {d['title']} ({', '.join(d.get('tags', []))})" for d in existing_dots]

    prompt = (
        "Sen 'intentional technology usage' (bilinçli teknoloji kullanımı) ve Active Recall odaklı kişisel bir odak koçusun.\n"
        f"Aşağıda kullanıcının {day_str} gününe ait özet aktivite akışı var:\n"
        + "\n".join(digest_lines)
        + "\n\nKullanıcının mevcut Second Brain Dot'larından bazıları:\n"
        + ("\n".join(dot_titles) if dot_titles else "(Henüz dot yok)")
        + "\n\nLütfen Türkçe, samimi ama net, kısa (en fazla 180 kelime) bir gün sonu analizi yaz:\n"
        "1) Günün odak ritmi & en belirgin sapma (drift) tetikleyicisi,\n"
        "2) Bugün tüketilenlerden zihinde tutmaya en değer 2-3 bilgi/bağlantı (varsa mevcut Dot'larla bağ kur),\n"
        "3) Yarın için 1 somut, küçük deney önerisi."
    )

    res = _call_llm(prompt, expect_json=False, timeout=30)
    if not res.get("ok"):
        return res
    db.save_reflection(day_str, ai_analysis=res["text"])
    return {"ok": True, "analysis": res["text"], "model": res.get("model", "")}


def run_ai_topic_naming(day_str: str) -> Dict[str, Any]:
    """Reads the entire day's chronological activity stream and uses Gemini/OpenAI to group it into
    4-10 BIG, cohesive, human-readable Turkish Story Chapters (e.g. '📜 Şiir ve Edebiyat').
    """
    day = analyze_day(day_str)
    # Build a compact chronological activity digest from coalesced clips across ALL apps/sites
    all_clips: List[Dict[str, Any]] = []
    for tr in day.get("timeline", {}).get("app_tracks", []):
        if tr.get("kind") == "audio":
            continue
        all_clips.extend(tr.get("clips") or [])
    all_clips.sort(key=lambda c: c["start_sec"])

    if not all_clips:
        return {"ok": False, "error": "Analiz edilecek aktivite kaydı yok."}

    # Keep top ~100 most informative items (skip microscopic <15s noise if very dense)
    filtered = [c for c in all_clips if c["duration_seconds"] >= 20] or all_clips
    if len(filtered) > 110:
        # Keep longest + evenly sampled items while preserving chronological order
        step = max(1, len(filtered) // 100)
        filtered = filtered[::step][:105]

    lines = []
    for c in filtered:
        dur_m = max(1, round(c["duration_seconds"] / 60))
        src = c.get("domain") or c.get("app_name") or ""
        lines.append(f"{c['start_hhmm']}-{c['end_hhmm']} ({dur_m}dk) [{src}] {c['title'][:75]}")

    story_meta = day.get("day_story") or {}
    bounds_info = (
        f"Bilgisayar başlangıç: {story_meta.get('first_active_hhmm', '?')}, "
        f"bitiş: {story_meta.get('last_active_hhmm', '?')}, "
        f"toplam aktif süre: {_fmt_dur_tr(story_meta.get('total_screen_seconds', 0))}"
    )
    if story_meta.get("offline_gaps"):
        gaps_txt = ", ".join(
            f"{g['start_hhmm']}-{g['end_hhmm']} ({_fmt_dur_tr(g['duration_seconds'])})"
            for g in story_meta["offline_gaps"][:4]
        )
        bounds_info += f", offline aralıklar: {gaps_txt}"

    prompt = (
        f"Aşağıda kullanıcının {day_str} günündeki kronolojik bilgisayar/tarayıcı/YouTube geçmişi var ({bounds_info}).\n"
        "Senden 3 şey istiyorum — hepsinde amaç 'şu kadar Chrome kullandın' yerine **içeriğe bakarak kullanıcının gününü gerçekten nasıl geçirdiğini** net, sade ve akıcı bir şekilde anlatmak:\n\n"
        "1) 'narrative': 2-3 cümlelik akıcı, samimi, okunabilir Türkçe gün özeti (ne zaman başladı/bitti, ne zaman offline oldu, vaktini asıl hangi konulara ayırdı).\n"
        "2) 'attention_topics': Günün TÜM içeriğini konulara göre toplayan 3-7 maddelik liste (ör. günün farklı saatlerinde araba videoları izlediyse tek satırda 'Araba İnceleme Videoları' + toplam dakika, 'Matematik & Ders Videoları', 'Şiir ve Edebiyat', 'FaceTime Görüşmesi' gibi). Her öğe: {title, icon, minutes, category, detail}.\n"
        "3) 'chapters': Günü kronolojik olarak **en fazla 4 ile 9 arasında BÜYÜK, BÜTÜN KONU BLOĞUNA** ayır. "
        "Küçük 2-3 dakikalık aramaları, farklı siteleri ve YouTube videolarını ortak konusuna göre TEK BÜYÜK BLOKTA birleştir "
        "(Örn: Antoloji + divan edebiyatı + YouTube Hayati İnanç = '📜 Şiir ve Edebiyat'; bol.com + Amazon + YouTube PS4 = '🎮 PS4 Oyun Araştırması'). "
        "Arada 15+ dk gerçek boşluk varsa orada bloğu kes, saat aralıkları çakışmasın.\n\n"
        "'category' alanı şunlardan biri olmalı: gaming, shopping, coding, ai, study, social, video, communication, music, web\n\n"
        "Yalnızca şu JSON formatında yanıt ver:\n"
        '{"narrative": "...", "attention_topics": [{"title": "Şiir ve Edebiyat", "icon": "📜", "minutes": 75, "category": "study", "detail": "Antoloji, divan edebiyatı ve YouTube sohbetleri"}], "chapters": [{"start_hhmm": "12:55", "end_hhmm": "13:16", "title": "📜 Şiir ve Müzik", "summary": "Kısa 1 cümle özet", "category": "study"}]}\n\n'
        "GÜNÜN AKTİVİTE AKIŞI:\n" + "\n".join(lines)
    )

    res = _call_llm(prompt, expect_json=True, timeout=45)
    if not res.get("ok"):
        return res

    raw_text = res["text"]
    try:
        m = re.search(r"\{[\s\S]*\}", raw_text)
        parsed = json.loads(m.group(0) if m else raw_text)
        chapters = parsed.get("chapters") if isinstance(parsed, dict) else parsed
        if not isinstance(chapters, list) or not chapters:
            return {"ok": False, "error": "AI geçerli konu blokları listesi döndürmedi."}

        clean_chapters = []
        for ch in chapters:
            if not isinstance(ch, dict):
                continue
            title = str(ch.get("title") or "").strip()
            s_hhmm = str(ch.get("start_hhmm") or "").strip()
            e_hhmm = str(ch.get("end_hhmm") or "").strip()
            if not title or not s_hhmm or not e_hhmm:
                continue
            clean_chapters.append(
                {
                    "start_hhmm": s_hhmm,
                    "end_hhmm": e_hhmm,
                    "title": title[:60],
                    "summary": str(ch.get("summary") or "").strip()[:180],
                    "category": str(ch.get("category") or "web").strip().lower(),
                }
            )

        if not clean_chapters:
            return {"ok": False, "error": "AI çıktısından geçerli bölüm çıkarılamadı."}

        clean_topics = []
        raw_topics = parsed.get("attention_topics") if isinstance(parsed, dict) else []
        if isinstance(raw_topics, list):
            for t in raw_topics[:8]:
                if not isinstance(t, dict) or not t.get("title"):
                    continue
                clean_topics.append(
                    {
                        "title": str(t.get("title")).strip()[:60],
                        "icon": str(t.get("icon") or "•").strip()[:4],
                        "minutes": max(1, int(t.get("minutes") or 5)),
                        "category": str(t.get("category") or "web").strip().lower(),
                        "detail": str(t.get("detail") or "").strip()[:120],
                    }
                )

        narrative = str(parsed.get("narrative") or "").strip()[:500] if isinstance(parsed, dict) else ""

        db.save_ai_story(
            day_str,
            {
                "narrative": narrative,
                "attention_topics": clean_topics,
                "chapters": clean_chapters,
            },
        )
        return {"ok": True, "updated": len(clean_chapters), "model": res.get("model", "")}
    except Exception as exc:
        return {"ok": False, "error": f"AI JSON ayrıştırma hatası: {exc}"}


TR_WEEKDAYS = ["Pzt", "Sal", "Çar", "Per", "Cum", "Cmt", "Paz"]
TR_MONTHS = ["", "Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"]


def analyze_week(anchor_day_str: str) -> Dict[str, Any]:
    """Returns a Google Calendar–style 7-day (Monday..Sunday) context grid containing anchor_day_str."""
    from datetime import date as date_cls, timedelta as td_cls

    try:
        anchor = date_cls.fromisoformat(anchor_day_str)
    except Exception:
        anchor = date_cls.today()

    monday = anchor - td_cls(days=anchor.weekday())
    today = date_cls.today()
    days_out: List[Dict[str, Any]] = []
    week_total_sec = 0

    for offset in range(7):
        d = monday + td_cls(days=offset)
        d_str = d.isoformat()
        data = analyze_day(d_str)
        active_sec = int(data["summary"].get("active_seconds", 0))
        week_total_sec += active_sec

        # Detect parallel FaceTime / call intervals on this day so calendar cards can show "+ FaceTime"
        call_ivs: List[Tuple[int, int, str]] = []
        for tr in data.get("timeline", {}).get("app_tracks", []):
            if tr.get("track_id") in ("facetime", "zoom", "discord", "whatsapp"):
                for cl in tr.get("clips") or []:
                    call_ivs.append((int(cl["start_sec"]), int(cl["end_sec"]), tr["name"]))

        cal_blocks = []
        for blk in data.get("timeline", {}).get("topic_blocks", []):
            b_s, b_e = int(blk["start_sec"]), int(blk["end_sec"])
            parallel_apps = []
            for cs, ce, cname in call_ivs:
                # Overlapping at least 3 min and not already the main label
                overlap = min(b_e, ce) - max(b_s, cs)
                if overlap >= 180 and cname.lower().replace("📞 ", "") not in (blk.get("label") or "").lower():
                    if cname not in parallel_apps:
                        parallel_apps.append(cname)
            cal_blk = dict(blk)
            cal_blk["parallel_note"] = (" + ".join(parallel_apps)) if parallel_apps else ""
            cal_blocks.append(cal_blk)

        days_out.append(
            {
                "day": d_str,
                "weekday_short": TR_WEEKDAYS[d.weekday()],
                "day_num": d.day,
                "month_short": TR_MONTHS[d.month],
                "is_today": d == today,
                "active_seconds": active_sec,
                "intentionality_score": data["summary"].get("intentionality_score", 0),
                "is_ai": bool(data.get("day_story", {}).get("is_ai", False)),
                "blocks": cal_blocks,
            }
        )

    sunday = monday + td_cls(days=6)
    return {
        "week_start": monday.isoformat(),
        "week_end": sunday.isoformat(),
        "week_label": f"{monday.day} {TR_MONTHS[monday.month]} – {sunday.day} {TR_MONTHS[sunday.month]} {sunday.year}",
        "prev_week_anchor": (monday - td_cls(days=7)).isoformat(),
        "next_week_anchor": (monday + td_cls(days=7)).isoformat(),
        "week_total_seconds": week_total_sec,
        "days": days_out,
    }
