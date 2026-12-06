from datetime import date, datetime, timedelta
from typing import Dict

from . import db


def seed_demo_day(target_day: str = "") -> Dict[str, int]:
    """Populates a realistic, clearly flagged (is_demo=1) day + starter dots so
    the user can explore Timeline, Drift Analysis, Active Recall, and Dot Graph immediately.
    """
    day_str = target_day or date.today().isoformat()
    base_dt = datetime.fromisoformat(f"{day_str}T09:00:00")

    # Remove previous demo events for this day so clicking multiple times is idempotent
    conn = db.get_connection()
    with conn:
        conn.execute("DELETE FROM events WHERE day = ? AND is_demo = 1", (day_str,))
    conn.close()

    blocks = [
        # (offset_min, duration_min, app, domain, url, title, media_title, media_artist)
        (0, 12, "Notion", "", "", "Haftalık Plan & Bugünün Niyeti", "", ""),
        (14, 48, "Visual Studio Code", "", "", "lucid-app — analyzer.py", "Time", "Hans Zimmer"),
        (63, 24, "Google Chrome", "youtube.com", "https://www.youtube.com/watch?v=PFDu9oVAE-g", "Eigenvectors and eigenvalues | Essence of linear algebra - 3Blue1Brown - YouTube", "", ""),
        (88, 6, "Google Chrome", "instagram.com", "https://www.instagram.com/reels/", "Instagram · Reels", "", ""),
        (95, 11, "Google Chrome", "youtube.com", "https://www.youtube.com/shorts/abc123", "Random Tech Shorts - YouTube", "", ""),
        (108, 38, "Visual Studio Code", "", "", "lucid-app — collector.py", "Cornfield Chase", "Hans Zimmer"),
        (148, 16, "WhatsApp", "", "", "WhatsApp", "", ""),
        (166, 25, "Idle", "", "", "Bilgisayar boşta", "", ""),
        (195, 34, "Google Chrome", "fs.blog", "https://fs.blog/spaced-repetition/", "Active Recall & Spaced Repetition: How Memory Consolidates", "Nuvole Bianche", "Ludovico Einaudi"),
        (231, 44, "Visual Studio Code", "", "", "lucid-app — force-graph.js", "Nuvole Bianche", "Ludovico Einaudi"),
        (277, 19, "Google Chrome", "youtube.com", "https://www.youtube.com/watch?v=Hu4Yvq-g7_Y", "How to Control Your Attention & Intentional Technology Usage (Huberman Lab) - YouTube", "", ""),
        (298, 9, "Google Chrome", "x.com", "https://x.com/home", "Home / X", "", ""),
        (309, 27, "Google Chrome", "developer.mozilla.org", "https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API", "Canvas API - Web APIs | MDN", "Intro", "The xx"),
        (340, 14, "Slack", "", "", "Slack — #general", "", ""),
        (360, 22, "Google Chrome", "youtube.com", "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "Lofi Hip Hop Radio - Beats to Relax/Study - YouTube", "Lofi Rain", "ChilledCow"),
        (385, 31, "Google Chrome", "arxiv.org", "https://arxiv.org/abs/1706.03762", "Attention Is All You Need — Paper Reading", "Experience", "Ludovico Einaudi"),
        (418, 12, "Google Chrome", "instagram.com", "https://www.instagram.com/", "Instagram", "", ""),
        (432, 36, "Google Chrome", "youtube.com", "https://www.youtube.com/watch?v=kCc8FmEb1nY", "Let's build GPT: from scratch, in code, spelled out (Andrej Karpathy) - YouTube", "", ""),
    ]

    events_added = 0
    conn = db.get_connection()
    with conn:
        for offset_min, dur_min, app, domain, url, title, m_title, m_artist in blocks:
            start = base_dt + timedelta(minutes=offset_min)
            # Insert 1-minute aggregated demo ticks so sessionizer builds realistic timelines
            for m in range(dur_min):
                ts = (start + timedelta(minutes=m)).isoformat(timespec="seconds")
                conn.execute(
                    """
                    INSERT INTO events (
                        timestamp, day, app_name, window_title, url, domain, page_title,
                        media_title, media_artist, media_app, idle_seconds, duration_seconds, is_demo
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
                    """,
                    (
                        ts,
                        day_str,
                        app,
                        title,
                        url,
                        domain,
                        title,
                        m_title,
                        m_artist,
                        "Spotify" if m_title else "",
                        300 if app == "Idle" else 0,
                        60,
                    ),
                )
                events_added += 1
    conn.close()

    # Seed starter dots if none exist yet
    existing_dots = db.list_dots()
    dots_added = 0
    if not existing_dots:
        starter_dots = [
            {
                "title": "Intentional Technology Usage Prensibi",
                "summary": "Ekran süresini azaltmak değil, pasif/refleksif tüketimi bilinçli seçime dönüştürmek asıl hedef.",
                "recall_note": "Araçları (Chrome) değil niyeti ölçmek gerekiyor; bilinçli dinlenme de değerli.",
                "source_type": "note",
                "tags": ["odak-verimlilik", "felsefe-psikoloji"],
                "day": day_str,
                "is_demo": 1,
            },
            {
                "title": "Same-Day Active Recall & Hafıza Pekiştirme",
                "summary": "Gün içinde yoğun bilgi tüketimi akşam 2 dakikalık tekrar ile uzun süreli hafızaya taşınır.",
                "recall_note": "Pasif izlemek unutuluyor; gün sonunda tek cümle kendi yorumumu eklemek dot'u bana ait kılıyor.",
                "source_type": "article",
                "source_url": "https://fs.blog/spaced-repetition/",
                "tags": ["ogrenme-hafiza", "odak-verimlilik"],
                "day": day_str,
                "is_demo": 1,
            },
            {
                "title": "Attention Residue (Dikkat Tortusu)",
                "summary": "Bir odak bloğunun ortasında 3 dakikalık sosyal medya kontrolü, tekrar derinleşmeyi 15-20 dk geciktiriyor.",
                "recall_note": "Zor bir problemde takıldığımda yeni sekme açma refleksimi fark etmek en büyük kazanç.",
                "source_type": "video",
                "tags": ["odak-verimlilik", "ogrenme-hafiza"],
                "day": day_str,
                "is_demo": 1,
            },
            {
                "title": "Transformer Mimarisi & Self-Attention Sezgisi",
                "summary": "Her token'ın bağlamdaki diğer token'lara ağırlık vererek anlam çıkarması.",
                "recall_note": "Query-Key-Value aslında dinamik bir bilgi grafiği (dot-link) gibi düşünülebilir.",
                "source_type": "article",
                "source_url": "https://arxiv.org/abs/1706.03762",
                "tags": ["yapay-zeka", "matematik"],
                "day": day_str,
                "is_demo": 1,
            },
            {
                "title": "Local-First Kişisel Veri Mimarisi",
                "summary": "Mahrem aktivite verilerinin kullanıcı cihazında SQLite/Markdown olarak saklanması.",
                "recall_note": "Kompakt, hızlı ve dışa aktarılabilir yapı güven veriyor.",
                "source_type": "deep_work",
                "tags": ["yazilim", "tasarim-urun"],
                "day": day_str,
                "is_demo": 1,
            },
        ]
        created_ids = []
        for sd in starter_dots:
            created = db.create_dot(sd)
            created_ids.append(created["id"])
            dots_added += 1
        if len(created_ids) >= 4:
            db.create_dot_link(created_ids[0], created_ids[2], "Drift ve niyetli kullanım bağı", "manual")
            db.create_dot_link(created_ids[1], created_ids[3], "Grafik & dikkat bağlantısı", "manual")

    db.save_reflection(
        day_str,
        intention="Sabah lineer cebir + Lucid prototipi üzerine 2 temiz blok çıkarmak, öğleden sonra makale okumak.",
    )

    return {"events_added": events_added, "dots_added": dots_added}
