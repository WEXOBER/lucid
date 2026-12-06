import json
import mimetypes
import os
import re
import signal
import sys
from datetime import date
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict
from urllib.parse import parse_qs, urlparse

from . import analyzer, db, demo_data, importer
from .collector import PassiveCollector

WEB_DIR = Path(__file__).resolve().parent.parent / "web"
HOST = "127.0.0.1"
PORT = int(os.environ.get("LUCID_PORT", "4789"))

collector = PassiveCollector()


def _export_dots_markdown() -> str:
    dots = db.list_dots()
    graph = db.get_graph_data()
    link_map: Dict[int, list] = {}
    title_map = {d["id"]: d["title"] for d in dots}
    for lnk in graph["links"]:
        s, t = lnk["source"], lnk["target"]
        link_map.setdefault(s, []).append(title_map.get(t, f"Dot #{t}"))
        link_map.setdefault(t, []).append(title_map.get(s, f"Dot #{s}"))

    lines = ["# Lucid Second Brain — Dot Arşivi\n"]
    for d in dots:
        lines.append(f"## {d['title']}")
        lines.append(f"- **Tarih:** {d['day']}  |  **Tür:** `{d['source_type']}`")
        if d.get("tags"):
            lines.append("- **Etiketler:** " + " ".join(f"#{t}" for t in d["tags"]))
        if d.get("source_url"):
            lines.append(f"- **Kaynak:** {d['source_url']}")
        if d.get("recall_note"):
            lines.append(f"\n> **Active Recall Notum:** {d['recall_note']}")
        if d.get("summary"):
            lines.append(f"\n{d['summary']}")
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

        if path == "/api/status":
            self._send_json(
                {
                    "collector": collector.get_status(),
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

        if path == "/api/dots":
            q = (qs.get("q") or [""])[0]
            self._send_json({"dots": db.list_dots(q)})
            return

        if path == "/api/graph":
            self._send_json(db.get_graph_data())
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
            collector.receive_browser_heartbeat(body)
            self._send_json({"ok": True})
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

        if path == "/api/ai/name-topics":
            day_str = body.get("day") or date.today().isoformat()
            res = analyzer.run_ai_topic_naming(day_str)
            self._send_json(res, 200 if res.get("ok") else 400)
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

        if path == "/api/settings":
            # Keep existing API key if empty string sent while not explicitly clearing
            if "ai_api_key" in body and body["ai_api_key"] == "" and not body.get("clear_api_key"):
                body.pop("ai_api_key", None)
            body.pop("clear_api_key", None)
            db.update_settings(body)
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

        if path == "/api/links":
            body = self._read_json()
            try:
                ok = db.delete_dot_link(int(body["source_id"]), int(body["target_id"]))
                self._send_json({"ok": ok})
            except Exception:
                self._send_json({"error": "Geçersiz link ID"}, 400)
            return

        self._send_json({"error": "Not found"}, 404)


def run_server() -> None:
    db.init_db()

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
                "Açmak için: Sistem Ayarları → Gizlilik ve Güvenlik → Tam Disk Erişimi → Terminal",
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

    # Seed initial demo day only if DB is still completely empty
    if not db.get_events_for_day(date.today().isoformat()) and not db.list_dots():
        demo_data.seed_demo_day(date.today().isoformat())

    collector.start()
    server = ThreadingHTTPServer((HOST, PORT), LucidHandler)
    print(f"✨ Lucid çalışıyor: http://{HOST}:{PORT}", flush=True)

    def _shutdown(signum: int, frame: Any) -> None:
        collector.stop()
        server.shutdown()
        sys.exit(0)

    signal.signal(signal.SIGINT, _shutdown)
    signal.signal(signal.SIGTERM, _shutdown)

    try:
        server.serve_forever()
    finally:
        collector.stop()


if __name__ == "__main__":
    run_server()
