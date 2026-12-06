# Lucid (V1 Prototip)

**Intentional Technology Usage + Active Recall + Kompakt Second Brain (Dot Graph)** — tamamen lokal çalışan macOS prototipi.

## Başlatma

Terminalde proje klasörüne girip tek komutla çalıştırabilirsin:

```bash
cd "/Users/vea/Documents/gravity projects/lucid"
./start.sh
```

Tarayıcı otomatik olarak `http://127.0.0.1:4789` adresini açar.

## Ne Yapar?
- **Pasif macOS Takipçisi:** Aktif uygulama, pencere başlığı, **Google Chrome** (ve Safari/Arc/Brave) sekme URL + başlığı, **Spotify** çalan parça ve *idle* (boşta) süresini her 5 saniyede bir lokal `data/lucid.db` SQLite dosyasına kaydeder.
- **Gün Akışı (Clarity & Focus):** Saatlik niyet dağılımı (Derin Odak, Öğrenme, İletişim, Bilinçli Dinlenme, Sapma/Drift), odak ortası sapma anları, Spotify × Odak korelasyonu ve 1 tıkla niyet düzeltme.
- **Gün Sonu Active Recall Ritüeli:** Gün boyu tükettiğin en yüksek sinyalli içerikleri kart olarak önüne getirir; 1 cümle hatırlama notunla **Dot** olarak hafızana kilitlemeni veya gürültü olarak elemeni sağlar.
- **Kompakt Dot Graph (Second Brain):** Etkileşimli force-directed ağ grafiği, ortak kavram bağlantıları, manuel dot-link, arama ve tek tıkla Obsidian uyumlu **Markdown dışa aktarma**.
- **Opsiyonel AI Katmanı:** API anahtarı olmadan anında çalışır; istersen Ayarlar’dan Gemini veya OpenAI API anahtarı ekleyip gün sonu derin koçluk analizini açabilirsin.

## macOS İzinleri (İlk Çalıştırmada)
Canlı Chrome/Spotify/Pencere verisi toplayabilmek için macOS ilk çalıştırmada **Otomasyon** izni sorabilir; izin verdiğinde üst bardaki takipçi ikonu yeşile döner.
