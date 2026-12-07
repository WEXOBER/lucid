import re
import subprocess
import threading
import time
from datetime import datetime
from typing import Any, Callable, Dict, List, Optional, Tuple
from urllib.parse import urlparse, parse_qs, quote

from . import db

CHROME_FAMILY = {
    "Google Chrome",
    "Google Chrome Canary",
    "Brave Browser",
    "Arc",
    "Microsoft Edge",
    "Chromium",
    "Vivaldi",
}

CALL_PROCESS_PATTERNS = [
    ("FaceTime", ("avconferenced", "facetime")),
    ("Zoom", ("zoom.us", "caphost")),
    ("Discord", ("discord",)),
    ("WhatsApp", ("whatsapp",)),
    ("Microsoft Teams", ("microsoft teams", "msteams")),
]


def _run_osascript(script: str, timeout: float = 2.0) -> Tuple[bool, str, str]:
    try:
        proc = subprocess.run(
            ["osascript", "-e", script],
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        if proc.returncode == 0:
            return True, proc.stdout.strip(), ""
        return False, "", proc.stderr.strip()
    except subprocess.TimeoutExpired:
        return False, "", "osascript timeout"
    except Exception as exc:
        return False, "", str(exc)


def list_running_gui_apps() -> List[str]:
    ok, out, _ = _run_osascript(
        'tell application "System Events" to get name of every application process whose background only is false',
        timeout=2.0,
    )
    if not ok or not out:
        return []
    skip = {"Lucid", "Finder", "System Settings", "System Preferences", "Terminal", "loginwindow"}
    apps = [a.strip() for a in out.split(",") if a.strip() and a.strip() not in skip]
    return sorted(set(apps), key=lambda x: x.lower())


def get_idle_seconds() -> int:
    try:
        proc = subprocess.run(
            ["ioreg", "-c", "IOHIDSystem"],
            capture_output=True,
            text=True,
            timeout=1.5,
        )
        if proc.returncode != 0:
            return 0
        m = re.search(r'"HIDIdleTime"\s*=\s*(\d+)', proc.stdout)
        if m:
            ns = int(m.group(1))
            return int(ns // 1_000_000_000)
    except Exception:
        pass
    return 0


def detect_background_activity() -> Tuple[str, bool]:
    """Uses macOS `pmset -g assertions` (zero special permissions required!) to detect:
    1) Active background calls (FaceTime/avconferenced, Zoom, Discord, WhatsApp, Teams) even when NOT frontmost!
    2) Active video/audio playback (so hands-free video watching isn't falsely marked Idle, while static idle tabs ARE!).
    Returns (bg_call_app, is_media_active).
    """
    try:
        proc = subprocess.run(
            ["pmset", "-g", "assertions"],
            capture_output=True,
            text=True,
            timeout=1.5,
        )
        if proc.returncode != 0:
            return "", False
        out = proc.stdout
    except Exception:
        return "", False

    bg_call = ""
    media_active = False

    # Inspect only active assertion lines (e.g. "pid 512(avconferenced): ... PreventUserIdleDisplaySleep ...")
    for line in out.splitlines():
        low = line.lower()
        if "pid " not in low:
            continue
        is_active_assertion = any(
            k in low
            for k in (
                "preventuseridledisplaysleep",
                "preventuseridlesystemsleep",
                "noidlesleepassertion",
                "displaywake",
                "audio",
                "video",
                "call",
                "camera",
                "mic",
            )
        )
        if not is_active_assertion:
            continue

        if not bg_call:
            for call_name, markers in CALL_PROCESS_PATTERNS:
                if any(m in low for m in markers):
                    # Avoid false positive when Discord/WhatsApp just sits idle without audio/display sleep prevention
                    if call_name in ("Discord", "WhatsApp") and "display" not in low and "audio" not in low and "mic" not in low:
                        continue
                    bg_call = call_name
                    media_active = True
                    break

        if any(m in low for m in ("video wake lock", "coreaudiod", "playing audio", "preventuseridledisplaysleep")):
            media_active = True

    return bg_call, media_active


def get_frontmost_app_and_window() -> Tuple[Optional[str], str, Optional[str]]:
    script = """
    tell application "System Events"
        set frontApp to first application process whose frontmost is true
        set appName to name of frontApp
        set winTitle to ""
        try
            if (count of windows of frontApp) > 0 then
                set winTitle to name of front window of frontApp
            end if
        end try
        return appName & "|||" & winTitle
    end tell
    """
    ok, out, err = _run_osascript(script)
    if not ok:
        return None, "", err
    parts = out.split("|||", 1)
    app_name = parts[0].strip() if parts else ""
    win_title = parts[1].strip() if len(parts) > 1 else ""
    return app_name or None, win_title, None


def get_browser_tab(app_name: str, expected_win_title: str = "") -> Tuple[str, str, Optional[str]]:
    if app_name in CHROME_FAMILY:
        # Improved multi-window Chrome AppleScript:
        # Iterates visible non-minimized windows and prefers exact title match with System Events focused window,
        # avoiding Chrome's notorious bug where `front window` gets stuck on Window 1 across Spaces/Profiles!
        escaped_hint = (expected_win_title or "").replace("\\", "\\\\").replace('"', '\\"')[:120]
        script = f"""
        tell application "{app_name}"
            if (count of windows) = 0 then return ""
            set hintTitle to "{escaped_hint}"
            set fallbackUrl to ""
            set fallbackTitle to ""
            repeat with w in windows
                try
                    if visible of w is true and minimized of w is false then
                        set tUrl to URL of active tab of w
                        set tTitle to title of active tab of w
                        if fallbackUrl is "" then
                            set fallbackUrl to tUrl
                            set fallbackTitle to tTitle
                        end if
                        if hintTitle is not "" and (hintTitle contains tTitle or tTitle contains hintTitle) then
                            return tUrl & "|||" & tTitle
                        end if
                    end if
                end try
            end repeat
            return fallbackUrl & "|||" & fallbackTitle
        end tell
        """
    elif app_name == "Safari":
        script = """
        tell application "Safari"
            if (count of windows) > 0 then
                set tabUrl to URL of current tab of front window
                set tabTitle to name of current tab of front window
                return tabUrl & "|||" & tabTitle
            end if
        end tell
        """
    else:
        return "", "", None

    ok, out, err = _run_osascript(script)
    if not ok:
        return "", "", err
    parts = out.split("|||", 1)
    url = parts[0].strip() if parts else ""
    title = parts[1].strip() if len(parts) > 1 else ""
    return url, title, None


def get_spotify_now_playing() -> Tuple[str, str]:
    script = """
    if application "Spotify" is running then
        tell application "Spotify"
            if player state is playing then
                set tName to name of current track
                set tArtist to artist of current track
                return tName & "|||" & tArtist
            end if
        end tell
    end if
    return ""
    """
    ok, out, _ = _run_osascript(script, timeout=1.5)
    if not ok or not out:
        return "", ""
    parts = out.split("|||", 1)
    track = parts[0].strip() if parts else ""
    artist = parts[1].strip() if len(parts) > 1 else ""
    return track, artist


def sanitize_url_and_domain(raw_url: str) -> Tuple[str, str]:
    if not raw_url:
        return "", ""
    try:
        parsed = urlparse(raw_url)
        domain = (parsed.netloc or "").lower()
        if domain.startswith("www."):
            domain = domain[4:]
        if "youtube.com" in domain and parsed.path == "/watch":
            qs = parse_qs(parsed.query)
            vid = qs.get("v", [""])[0]
            clean = f"https://www.youtube.com/watch?v={vid}" if vid else f"{parsed.scheme}://{parsed.netloc}{parsed.path}"
            return clean, domain
        clean = f"{parsed.scheme}://{parsed.netloc}{parsed.path}"
        return clean, domain
    except Exception:
        return raw_url[:240], ""


class PassiveCollector:
    def __init__(self) -> None:
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._lock = threading.Lock()
        self._browser_ext_state: Dict[str, Any] = {
            "received_at": 0.0,
            "url": "",
            "title": "",
            "audible": False,
            "incognito": False,
            "bg_audible_tabs": [],
        }
        self.status: Dict[str, Any] = {
            "running": False,
            "paused": False,
            "permission_issue": False,
            "permission_message": "",
            "last_poll_at": "",
            "last_event": None,
            "polls_count": 0,
            "extension_connected": False,
            "bg_call_app": "",
            "last_blocked_app": "",
        }
        self._shield_state_fn: Optional[Callable[[], Dict[str, Any]]] = None
        self._last_app_gate_ts: Dict[str, float] = {}

    def set_shield_state_fn(self, fn: Callable[[], Dict[str, Any]]) -> None:
        self._shield_state_fn = fn

    def receive_browser_heartbeat(self, payload: Dict[str, Any]) -> None:
        with self._lock:
            self._browser_ext_state = {
                "received_at": time.time(),
                "url": str(payload.get("url") or ""),
                "title": str(payload.get("title") or ""),
                "audible": bool(payload.get("audible", False)),
                "incognito": bool(payload.get("incognito", False)),
                "bg_audible_tabs": payload.get("bg_audible_tabs") or [],
            }
            self.status["extension_connected"] = True

    def _get_fresh_ext_state(self) -> Optional[Dict[str, Any]]:
        with self._lock:
            st = dict(self._browser_ext_state)
        if time.time() - float(st.get("received_at", 0.0)) <= 15.0:
            return st
        return None

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._run_loop, daemon=True, name="LucidCollector")
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread:
            self._thread.join(timeout=2.0)
        with self._lock:
            self.status["running"] = False

    def get_status(self) -> Dict[str, Any]:
        settings = db.get_all_settings()
        ext_fresh = self._get_fresh_ext_state() is not None
        with self._lock:
            st = dict(self.status)
        st["paused"] = bool(settings.get("collector_paused", False))
        st["poll_interval_sec"] = int(settings.get("poll_interval_sec", 5))
        st["extension_connected"] = ext_fresh
        return st

    def _run_loop(self) -> None:
        with self._lock:
            self.status["running"] = True

        while not self._stop_event.is_set():
            settings = db.get_all_settings()
            interval = max(2, min(60, int(settings.get("poll_interval_sec", 5))))
            paused = bool(settings.get("collector_paused", False))

            if paused:
                with self._lock:
                    self.status["paused"] = True
                self._stop_event.wait(timeout=2.0)
                continue

            try:
                self._poll_once(settings, interval)
            except Exception as exc:
                with self._lock:
                    self.status["permission_issue"] = True
                    self.status["permission_message"] = str(exc)

            self._sleep_with_app_shield(float(interval), settings)

        with self._lock:
            self.status["running"] = False

    def _sleep_with_app_shield(self, total_sec: float, settings: Dict[str, Any]) -> None:
        # While waiting between normal 5s activity polls, run a fast 1.5s check for blocked desktop apps!
        deadline = time.time() + total_sec
        while not self._stop_event.is_set():
            rem = deadline - time.time()
            if rem <= 0:
                break
            step = min(1.5, rem)
            if self._stop_event.wait(timeout=step):
                break
            if deadline - time.time() > 0.35:
                try:
                    self._check_and_block_frontmost_app(settings)
                except Exception:
                    pass

    def _check_and_block_frontmost_app(self, settings: Dict[str, Any], known_app: str = "") -> bool:
        if not self._shield_state_fn:
            return False
        if not settings.get("shield_app_blocker_enabled", True):
            return False
        blocked_apps = [str(a).strip() for a in (settings.get("shield_blocked_apps") or []) if str(a).strip()]
        if not blocked_apps:
            return False

        sh = self._shield_state_fn()
        if not sh or not sh.get("active"):
            return False

        app_name = known_app
        if not app_name:
            app_name, _, err = get_frontmost_app_and_window()
            if err or not app_name:
                return False

        low_app = app_name.strip().lower()
        safe_core = {
            "lucid", "finder", "google chrome", "safari", "arc", "brave browser",
            "system settings", "system preferences", "terminal", "iterm2", "loginwindow",
            "cursor", "code", "antigravity", "activity monitor",
        }
        if low_app in safe_core:
            return False

        matched_entry = ""
        for entry in blocked_apps:
            low_e = entry.lower()
            if low_app == low_e or low_e in low_app or (len(low_app) >= 4 and low_app in low_e):
                matched_entry = entry
                break
        if not matched_entry:
            return False

        # Check temporary 3-min reflection pass for app:<name>
        passes = sh.get("active_passes") or {}
        if f"app:{low_app}" in passes or f"app:{matched_entry.lower()}" in passes:
            return False

        # Block! Gently hide the distracting app (zero data loss) and surface Lucid's reflection gate
        safe_as_name = app_name.replace('"', '\\"')
        _run_osascript(f'tell application "System Events" to set visible of process "{safe_as_name}" to false', timeout=1.5)

        now_ts = time.time()
        last_gate = self._last_app_gate_ts.get(low_app, 0.0)
        if now_ts - last_gate >= 12.0:
            self._last_app_gate_ts[low_app] = now_ts
            reason = sh.get("block_reason") or "focus"
            gate_url = (
                f"http://127.0.0.1:4789/blocked.html"
                f"?domain={quote('app:' + app_name)}&target={quote('app://' + app_name)}&reason={quote(reason)}"
            )
            try:
                subprocess.Popen(["open", gate_url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            except Exception:
                pass

        with self._lock:
            self.status["last_blocked_app"] = app_name
        return True

    def _poll_once(self, settings: Dict[str, Any], interval: int) -> None:
        now = datetime.now()
        ts = now.isoformat(timespec="seconds")
        day_str = now.date().isoformat()
        idle_sec = get_idle_seconds()
        base_idle_threshold = int(settings.get("idle_threshold_sec", 120))

        bg_call_app, pm_media_active = detect_background_activity()
        ext_state = self._get_fresh_ext_state()

        app_name, win_title, err = get_frontmost_app_and_window()
        if err or not app_name:
            with self._lock:
                self.status["last_poll_at"] = ts
                self.status["permission_issue"] = True
                self.status["permission_message"] = (
                    "macOS Otomasyon / Erişilebilirlik izni gerekli. "
                    "Sistem Ayarları → Gizlilik ve Güvenlik → Otomasyon altından Terminal/Python erişimine izin verin."
                )
            return

        # Enforce Desktop App Focus Shield immediately if frontmost app is blocked!
        try:
            self._check_and_block_frontmost_app(settings, known_app=app_name)
        except Exception:
            pass

        # If FaceTime/Zoom is itself frontmost, don't duplicate it as bg_call_app
        if bg_call_app and app_name.lower() == bg_call_app.lower():
            bg_call_app = ""

        url = ""
        domain = ""
        page_title = ""
        browser_err = None
        is_incognito = False
        tab_audible = False

        if app_name in CHROME_FAMILY:
            # Prefer 100% accurate Chrome Extension heartbeat when connected!
            if ext_state and ext_state.get("url"):
                is_incognito = bool(ext_state.get("incognito", False))
                tab_audible = bool(ext_state.get("audible", False))
                if not is_incognito:
                    url, domain = sanitize_url_and_domain(ext_state["url"])
                    page_title = ext_state.get("title") or win_title
            else:
                raw_url, tab_title, browser_err = get_browser_tab(app_name, win_title)
                url, domain = sanitize_url_and_domain(raw_url)
                page_title = tab_title or win_title
        elif app_name == "Safari":
            raw_url, tab_title, browser_err = get_browser_tab(app_name, win_title)
            url, domain = sanitize_url_and_domain(raw_url)
            page_title = tab_title or win_title

        media_title, media_artist = get_spotify_now_playing()
        media_app = "Spotify" if media_title else ""

        # If Spotify isn't playing, check if Chrome Extension reports an audible background YouTube/Kick/media tab
        if not media_title and ext_state:
            bg_tabs: List[Dict[str, Any]] = ext_state.get("bg_audible_tabs") or []
            for bt in bg_tabs:
                bt_title = (bt.get("title") or "").strip()
                bt_url = (bt.get("url") or "").strip()
                if bt_title and bt_url != url:
                    media_title = bt_title[:140]
                    _, bt_dom = sanitize_url_and_domain(bt_url)
                    media_artist = bt_dom or "Chrome (Ses)"
                    media_app = "Chrome"
                    break

        # Ignore Lucid's own dashboard tab so reviewing your day doesn't skew stats
        if domain in ("127.0.0.1:4789", "localhost:4789") or "Lucid —" in (page_title or win_title):
            with self._lock:
                self.status["last_poll_at"] = ts
                self.status["permission_issue"] = False
                self.status["permission_message"] = ""
                self.status["bg_call_app"] = bg_call_app
            return

        # Dynamic smart idle threshold:
        # - Video/audio playing or active call -> allow hands-free watching/talking (up to 300s)
        # - Static page (Gemini, docs, Chrome tab left open) -> mark Idle quickly (60s) so ghost tabs NEVER inflate hours!
        is_media_or_call = pm_media_active or tab_audible or bool(bg_call_app) or (app_name in ("FaceTime", "Zoom", "Discord"))
        effective_idle_threshold = max(base_idle_threshold, 300) if is_media_or_call else min(base_idle_threshold, 60)

        # Apply privacy filters
        privacy_apps = [a.lower() for a in settings.get("privacy_apps", [])]
        privacy_domains = [d.lower() for d in settings.get("privacy_domains", [])]

        is_private = is_incognito
        if app_name.lower() in privacy_apps:
            is_private = True
        if domain and any(pd in domain for pd in privacy_domains):
            is_private = True
        if "incognito" in (win_title or "").lower() or "gizli" in (win_title or "").lower():
            is_private = True

        if is_private:
            event = {
                "timestamp": ts,
                "day": day_str,
                "app_name": "Özel / Maskelenmiş",
                "window_title": "",
                "url": "",
                "domain": "",
                "page_title": "",
                "media_title": media_title,
                "media_artist": media_artist,
                "media_app": media_app,
                "idle_seconds": idle_sec,
                "duration_seconds": interval,
                "is_demo": 0,
                "source": "live",
                "bg_call_app": bg_call_app,
            }
        elif idle_sec >= effective_idle_threshold:
            event = {
                "timestamp": ts,
                "day": day_str,
                "app_name": "Idle",
                "window_title": "Bilgisayar boşta",
                "url": "",
                "domain": "",
                "page_title": "",
                "media_title": media_title,
                "media_artist": media_artist,
                "media_app": media_app,
                "idle_seconds": idle_sec,
                "duration_seconds": interval,
                "is_demo": 0,
                "source": "live",
                "bg_call_app": bg_call_app,
            }
        else:
            event = {
                "timestamp": ts,
                "day": day_str,
                "app_name": app_name,
                "window_title": win_title[:240],
                "url": url[:400],
                "domain": domain[:120],
                "page_title": page_title[:240],
                "media_title": media_title[:160],
                "media_artist": media_artist[:160],
                "media_app": media_app,
                "idle_seconds": idle_sec,
                "duration_seconds": interval,
                "is_demo": 0,
                "source": "live",
                "bg_call_app": bg_call_app,
            }

        db.insert_event(event)

        with self._lock:
            self.status["last_poll_at"] = ts
            self.status["last_event"] = event
            self.status["polls_count"] = int(self.status.get("polls_count", 0)) + 1
            self.status["bg_call_app"] = bg_call_app
            if browser_err and not ext_state:
                self.status["permission_issue"] = True
                self.status["permission_message"] = (
                    f"{app_name} sekme bilgisi alınamadı. macOS Otomasyon iznini onaylayın."
                )
            else:
                self.status["permission_issue"] = False
                self.status["permission_message"] = ""
