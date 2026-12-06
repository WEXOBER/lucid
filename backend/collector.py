import re
import subprocess
import threading
import time
from datetime import datetime, date
from typing import Any, Dict, Optional, Tuple
from urllib.parse import urlparse, parse_qs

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


def get_browser_tab(app_name: str) -> Tuple[str, str, Optional[str]]:
    if app_name in CHROME_FAMILY:
        script = f"""
        tell application "{app_name}"
            if (count of windows) > 0 then
                set tabUrl to URL of active tab of front window
                set tabTitle to title of active tab of front window
                return tabUrl & "|||" & tabTitle
            end if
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
        # Keep YouTube video ID so we know exact video, strip other noisy query params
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
        self.status: Dict[str, Any] = {
            "running": False,
            "paused": False,
            "permission_issue": False,
            "permission_message": "",
            "last_poll_at": "",
            "last_event": None,
            "polls_count": 0,
        }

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
        with self._lock:
            st = dict(self.status)
        st["paused"] = bool(settings.get("collector_paused", False))
        st["poll_interval_sec"] = int(settings.get("poll_interval_sec", 5))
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

            self._stop_event.wait(timeout=float(interval))

        with self._lock:
            self.status["running"] = False

    def _poll_once(self, settings: Dict[str, Any], interval: int) -> None:
        now = datetime.now()
        ts = now.isoformat(timespec="seconds")
        day_str = now.date().isoformat()
        idle_sec = get_idle_seconds()
        idle_threshold = int(settings.get("idle_threshold_sec", 120))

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

        url = ""
        domain = ""
        page_title = ""
        browser_err = None

        if app_name in CHROME_FAMILY or app_name == "Safari":
            raw_url, tab_title, browser_err = get_browser_tab(app_name)
            url, domain = sanitize_url_and_domain(raw_url)
            page_title = tab_title or win_title

        media_title, media_artist = get_spotify_now_playing()
        media_app = "Spotify" if media_title else ""

        # Ignore Lucid's own dashboard tab so reviewing your day doesn't skew stats
        if domain in ("127.0.0.1:4789", "localhost:4789") or "Lucid —" in (page_title or win_title):
            with self._lock:
                self.status["last_poll_at"] = ts
                self.status["permission_issue"] = False
                self.status["permission_message"] = ""
            return

        # Apply privacy filters
        privacy_apps = [a.lower() for a in settings.get("privacy_apps", [])]
        privacy_domains = [d.lower() for d in settings.get("privacy_domains", [])]

        is_private = False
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
            }
        elif idle_sec >= idle_threshold:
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
            }

        db.insert_event(event)

        with self._lock:
            self.status["last_poll_at"] = ts
            self.status["last_event"] = event
            self.status["polls_count"] = int(self.status.get("polls_count", 0)) + 1
            if browser_err:
                self.status["permission_issue"] = True
                self.status["permission_message"] = (
                    f"{app_name} sekme bilgisi alınamadı. macOS Otomasyon iznini onaylayın."
                )
            else:
                self.status["permission_issue"] = False
                self.status["permission_message"] = ""
