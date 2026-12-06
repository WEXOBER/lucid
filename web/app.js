(() => {
  const state = {
    currentView: "timeline",
    selectedDay: "",
    availableDays: [],
    dayData: null,
    scheduleLayout: "calendar", // calendar (7-day Google Calendar) | premiere (horizontal tracks)
    weekData: null,
    timelineMode: "app", // app | activity
    timelineZoom: 1,
    highlightedTrackId: null,
    selectedDrilldown: null, // { title, subtitle, clips, trackColor }
    graphData: { nodes: [], links: [], tags: [] },
    selectedDotId: null,
    activeTagFilter: "",
    graphSearch: "",
    settings: null,
  };

  const TYPE_COLORS = {
    video: "#f87171",
    article: "#60a5fa",
    deep_work: "#4ade80",
    music: "#fbbf24",
    note: "#c084fc",
  };

  const TYPE_LABELS = {
    video: "Video",
    article: "Makale",
    deep_work: "Derin Çalışma",
    music: "Müzik",
    note: "Fikir / Not",
  };

  const INTENT_OPTIONS = [
    { value: "deep_focus", label: "Derin Odak" },
    { value: "learning", label: "Öğrenme" },
    { value: "communication", label: "İletişim" },
    { value: "intentional_rest", label: "Bilinçli Dinlenme" },
    { value: "drift", label: "Sapma (Drift)" },
    { value: "idle", label: "Boşta" },
  ];

  // ---------- Helpers ----------
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtDuration(sec) {
    const s = Math.max(0, Math.round(sec || 0));
    if (s < 60) return `${s} sn`;
    const mins = Math.round(s / 60);
    if (mins < 60) return `${mins} dk`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m > 0 ? `${h} sa ${m} dk` : `${h} sa`;
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 3000);
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
      ...opts,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  // ---------- Navigation ----------
  function switchView(viewName) {
    state.currentView = viewName;
    $$(".nav-tab").forEach((b) => b.classList.toggle("active", b.dataset.view === viewName));
    $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${viewName}`));
    if (viewName === "plan") {
      loadPlan(state.selectedDay);
    } else if (viewName === "graph") {
      loadGraph().then(() => {
        requestAnimationFrame(() => {
          graphEngine.resize();
          graphEngine.fitToView();
          graphEngine.start();
        });
      });
    } else if (viewName === "settings") {
      loadSettings();
    }
  }

  let _lastGraphSyncedDays = -1;
  let _lastDotsCount = -1;

  function renderGraphSyncPill(gs) {
    const dot = $("#graphSyncDot");
    const txt = $("#graphSyncText");
    if (!dot || !txt || !gs) return;
    dot.className = "status-dot";
    if (gs.running) {
      dot.classList.add("syncing");
      txt.textContent = gs.message || "Otomatik örülüyor...";
    } else if (gs.last_error) {
      dot.classList.add("paused");
      txt.textContent = gs.message || "Yeniden denenecek";
    } else {
      dot.classList.add("live");
      txt.textContent = gs.message || "Otomatik güncel";
    }
  }

  // ---------- Status & Live Collector Polling ----------
  async function pollStatus() {
    try {
      const st = await api("/api/status");
      state.availableDays = st.available_days || [st.today];
      if (!state.selectedDay) {
        state.selectedDay = st.today;
      }
      renderDayPicker();

      const dotsCount = st.dots_count ?? 0;
      $("#dotsCountBadge").textContent = String(dotsCount);
      $("#demoBanner").classList.toggle("hidden", !st.has_demo_data);

      // Update living Second Brain auto-sync indicator & live-refresh graph when new days land
      if (st.graph_sync) {
        renderGraphSyncPill(st.graph_sync);
        const syncedDays = st.graph_sync.synced_days ?? 0;
        if (
          state.currentView === "graph" &&
          (_lastGraphSyncedDays !== -1 && (syncedDays !== _lastGraphSyncedDays || dotsCount !== _lastDotsCount))
        ) {
          loadGraph(false);
        }
        _lastGraphSyncedDays = syncedDays;
      }
      _lastDotsCount = dotsCount;

      const c = st.collector || {};
      const dot = $("#collectorDot");
      const text = $("#collectorText");
      dot.className = "status-dot";

      if (c.paused) {
        dot.classList.add("paused");
        text.textContent = "Takipçi Duraklatıldı";
      } else if (c.permission_issue) {
        dot.classList.add("warn");
        text.textContent = "macOS İzni Bekleniyor";
      } else if (c.running) {
        dot.classList.add("live");
        const ev = c.last_event;
        const callTag = c.bg_call_app ? ` · 📞 ${c.bg_call_app}` : "";
        if (ev) {
          const media = ev.media_title ? ` · ♪ ${ev.media_title}` : "";
          const label = ev.domain || ev.app_name;
          text.textContent = `Canlı: ${label}${callTag}${media}`;
        } else {
          text.textContent = `Canlı İzleniyor${callTag}`;
        }
      } else {
        text.textContent = "Bağlantı Yok";
      }

      const extBadge = $("#extBridgeBadge");
      const extStatus = $("#extBridgeStatus");
      if (extBadge && extStatus) {
        if (c.extension_connected) {
          extBadge.textContent = "✓ Bağlı";
          extBadge.className = "mini-pill emerald";
          extStatus.textContent = "Chrome eklentisi aktif — çoklu pencere ve arka plan sesli sekmeler %100 doğrulukla alınıyor.";
        } else {
          extBadge.textContent = "Kurulu Değil";
          extBadge.className = "mini-pill";
        }
      }

      if (c.permission_issue && !c.paused) {
        $("#permissionMsg").textContent = c.permission_message || "Otomasyon izni gerekli.";
        $("#permissionBanner").classList.remove("hidden");
      } else {
        $("#permissionBanner").classList.add("hidden");
      }
    } catch {
      $("#collectorText").textContent = "Sunucu Kapalı";
    }
  }

  function renderDayPicker() {
    const sel = $("#daySelect");
    const cur = state.selectedDay;
    const optionsHtml = state.availableDays
      .map((d) => `<option value="${esc(d)}" ${d === cur ? "selected" : ""}>${esc(d)}</option>`)
      .join("");
    if (sel.innerHTML !== optionsHtml) {
      sel.innerHTML = optionsHtml;
    }
  }

  // ---------- Day Data Loading & Rendering ----------
  async function loadDay(dayStr, refreshWeek = true) {
    const dayChanged = dayStr && dayStr !== state.selectedDay;
    state.selectedDay = dayStr || state.selectedDay;
    if (dayChanged) {
      state.highlightedTrackId = null;
      state.selectedDrilldown = null;
      $("#drilldownPanel")?.classList.add("hidden");
    }
    const data = await api(`/api/day?date=${encodeURIComponent(state.selectedDay)}`);
    state.dayData = data;
    renderTimelineView(data);
    loadPlan(state.selectedDay).catch(() => {});
    if (refreshWeek && state.scheduleLayout === "calendar") {
      await loadWeek(state.selectedDay);
    }
  }

  let gcalHasAutoScrolled = false;

  async function loadWeek(anchorDay) {
    const d = anchorDay || state.selectedDay;
    const week = await api(`/api/week?date=${encodeURIComponent(d)}`);
    state.weekData = week;
    renderWeeklyCalendar(week);
  }

  function setScheduleLayout(layout) {
    state.scheduleLayout = layout;
    $$("#scheduleLayoutSwitch .seg-btn").forEach((b) =>
      b.classList.toggle("active", b.dataset.layout === layout)
    );
    const isCal = layout === "calendar";
    $("#gcalWrap").classList.toggle("hidden", !isCal);
    $("#weekNavBar").classList.toggle("hidden", !isCal);
    $("#premiereShell").classList.toggle("hidden", isCal);
    $("#timelineModeSwitch").classList.toggle("hidden", isCal);
    $("#premiereZoomGroup").classList.toggle("hidden", isCal);
    $("#premiereHoverTip").classList.add("hidden");

    if (isCal) {
      loadWeek(state.selectedDay);
    } else if (state.dayData?.timeline) {
      renderPremiereTimeline(state.dayData.timeline);
    }
  }

  function renderWeeklyCalendar(week) {
    const wrap = $("#gcalWrap");
    if (!week || !week.days) return;

    $("#weekLabel").textContent = week.week_label || "";
    $("#weekTotalBadge").textContent = week.week_total_seconds
      ? `· Haftalık toplam: ${fmtDuration(week.week_total_seconds)}`
      : "";

    const PX_PER_HOUR = 64;
    const prevScroll = wrap.querySelector(".gcal-body-scroll")?.scrollTop;

    const headCols = week.days
      .map((d) => {
        const isSel = d.day === state.selectedDay;
        const aiDot = d.is_ai ? " ✨" : "";
        return `
          <div class="gcal-day-head ${d.is_today ? "today" : ""} ${isSel ? "selected" : ""}" data-cal-day="${esc(d.day)}" title="Bu günün özetini aç">
            <div class="gcal-weekday">${esc(d.weekday_short)}${aiDot}</div>
            <div class="gcal-daynum">${d.day_num}</div>
            <div class="gcal-day-total">${d.active_seconds > 0 ? fmtDuration(d.active_seconds) : "—"}</div>
          </div>`;
      })
      .join("");

    const hourLabels = [];
    for (let h = 0; h < 24; h++) {
      if (h > 0) {
        hourLabels.push(
          `<div class="gcal-hour-label" style="top:${h * PX_PER_HOUR}px;">${String(h).padStart(2, "0")}:00</div>`
        );
      }
    }

    const now = new Date();
    const nowPx = ((now.getHours() * 3600 + now.getMinutes() * 60) / 3600) * PX_PER_HOUR;

    const dayCols = week.days
      .map((d, dIdx) => {
        const isSel = d.day === state.selectedDay;
        const eventsHtml = (d.blocks || [])
          .map((blk, bIdx) => {
            const topPx = (blk.start_sec / 3600) * PX_PER_HOUR;
            const rawH = ((blk.end_sec - blk.start_sec) / 3600) * PX_PER_HOUR;
            const heightPx = Math.max(24, rawH - 2);
            const col = blk.color || "#60a5fa";
            const bg = hexToRgba(col, 0.24);
            const showMeta = heightPx >= 36;
            const showParallel = heightPx >= 52 && blk.parallel_note;
            return `
              <div
                class="gcal-event"
                data-didx="${dIdx}"
                data-bidx="${bIdx}"
                style="top:${topPx.toFixed(1)}px;height:${heightPx.toFixed(1)}px;background:${bg};border-left:3.5px solid ${esc(col)};"
                title="${esc(blk.label)} (${esc(blk.start_hhmm)}–${esc(blk.end_hhmm)} · ${fmtDuration(blk.active_seconds)})"
              >
                <div class="gcal-event-title">${esc(blk.label)}</div>
                ${showMeta ? `<div class="gcal-event-meta">${esc(blk.start_hhmm)}–${esc(blk.end_hhmm)} · ${fmtDuration(blk.active_seconds)}</div>` : ""}
                ${showParallel ? `<div class="gcal-event-parallel">+ ${esc(blk.parallel_note)}</div>` : ""}
              </div>`;
          })
          .join("");

        const nowLine = d.is_today
          ? `<div class="gcal-now-line" style="top:${nowPx.toFixed(1)}px;"></div>`
          : "";

        return `<div class="gcal-day-col ${isSel ? "selected" : ""}">${eventsHtml}${nowLine}</div>`;
      })
      .join("");

    wrap.innerHTML = `
      <div class="gcal-header">
        <div class="gcal-gutter-head">SAAT</div>
        ${headCols}
      </div>
      <div class="gcal-body-scroll" id="gcalBodyScroll">
        <div class="gcal-grid">
          <div class="gcal-time-col">${hourLabels.join("")}</div>
          ${dayCols}
        </div>
      </div>`;

    const scroller = $("#gcalBodyScroll");
    if (scroller) {
      if (prevScroll !== undefined) {
        scroller.scrollTop = prevScroll;
      } else if (!gcalHasAutoScrolled) {
        // Auto-scroll cleanly to 08:00 on first load so daytime hours fill the screen
        scroller.scrollTop = 8 * PX_PER_HOUR - 12;
        gcalHasAutoScrolled = true;
      }
    }

    // Click any day header → switch selected day & update Hero Summary Card
    wrap.querySelectorAll(".gcal-day-head").forEach((hdr) => {
      hdr.addEventListener("click", async () => {
        const targetDay = hdr.dataset.calDay;
        if (!targetDay) return;
        await loadDay(targetDay, false);
        renderWeeklyCalendar(state.weekData);
        renderDayPicker();
      });
    });

    // Click any calendar event block → select that day & open full Drill-Down detail panel
    wrap.querySelectorAll(".gcal-event").forEach((evEl) => {
      evEl.addEventListener("click", async () => {
        const dObj = week.days[Number(evEl.dataset.didx)];
        const blk = dObj.blocks[Number(evEl.dataset.bidx)];
        wrap.querySelectorAll(".gcal-event.selected").forEach((x) => x.classList.remove("selected"));
        evEl.classList.add("selected");

        if (dObj.day !== state.selectedDay) {
          await loadDay(dObj.day, false);
          renderDayPicker();
        }
        const summaryPart = blk.summary ? `${blk.summary} · ` : "";
        const parPart = blk.parallel_note ? ` · Paralel: ${blk.parallel_note}` : "";
        openDrilldown({
          title: blk.label,
          subtitle: `${dObj.day} · ${summaryPart}${blk.start_hhmm} – ${blk.end_hhmm} · ${blk.clip_count} içerik · ${fmtDuration(blk.active_seconds)}${parPart}`,
          clips: blk.clips || [],
          trackColor: blk.color,
          topicBlockKey: blk.block_key,
        });
        $("#drilldownPanel").scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    });
  }

  function secToHHMM(sec) {
    const clamped = Math.max(0, Math.min(86399, Math.floor(sec)));
    const h = Math.floor(clamped / 3600);
    const m = Math.floor((clamped % 3600) / 60);
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }

  function hexToRgba(hex, alpha) {
    const clean = (hex || "#60a5fa").replace("#", "");
    const num = parseInt(clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean, 16);
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function renderNarrativeMarkdown(mdText) {
    const raw = String(mdText || "").trim();
    if (!raw) return `<p class="muted">Bu gün için henüz kayıtlı aktivite yok.</p>`;

    const formatInline = (line) => {
      let safe = esc(line);
      // Highlight bold time stamps like **12:48–14:20 (1 sa 32 dk):**
      safe = safe.replace(
        /\*\*(\d{1,2}:\d{2}\s*[–\-]\s*\d{1,2}:\d{2}[^*]*?)\*\*/g,
        '<strong class="md-time">$1</strong>'
      );
      safe = safe.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      safe = safe.replace(/`([^`]+)`/g, "<code>$1</code>");
      return safe;
    };

    const lines = raw.split(/\r?\n/);
    const html = [];
    let inList = false;

    const closeList = () => {
      if (inList) {
        html.push("</ul>");
        inList = false;
      }
    };

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        closeList();
        continue;
      }
      if (/^#{1,4}\s+/.test(trimmed)) {
        closeList();
        const headingText = trimmed.replace(/^#{1,4}\s+/, "");
        html.push(`<h3 class="md-heading">${formatInline(headingText)}</h3>`);
      } else if (/^([-*•])\s+/.test(trimmed)) {
        if (!inList) {
          html.push('<ul class="md-list">');
          inList = true;
        }
        const itemText = trimmed.replace(/^([-*•])\s+/, "");
        html.push(`<li>${formatInline(itemText)}</li>`);
      } else {
        closeList();
        html.push(`<p class="md-para">${formatInline(trimmed)}</p>`);
      }
    }
    closeList();
    return html.join("");
  }

  function renderTimelineView(data) {
    const s = data.summary || {};

    // 1. FIRST-GLANCE DAILY STORY HERO CARD
    const story = data.day_story || {};
    $("#statScreenTime").textContent = `🖥 Bilgisayar: ${fmtDuration(story.total_screen_seconds || s.active_seconds || 0)}`;
    $("#statBounds").textContent = story.first_active_hhmm
      ? `🌅 ${story.first_active_hhmm} → ${story.last_active_hhmm}`
      : "🌅 — → —";
    $("#statOffline").textContent = story.total_offline_seconds
      ? `🌙 Offline: ${fmtDuration(story.total_offline_seconds)} (${(story.offline_gaps || []).length} ara)`
      : "🌙 Uzun offline ara yok";

    const score = s.intentionality_score || 0;
    const sp = $("#scorePill");
    sp.textContent = `Niyet: ${score}`;
    sp.className = "score-pill" + (score >= 70 ? "" : score >= 45 ? " mid" : " low");

    const heroAiBtn = $("#heroAiStoryBtn");
    if (heroAiBtn && !heroAiBtn.disabled) {
      heroAiBtn.textContent = story.is_ai ? "✓ AI Özeti · Yenile" : "✨ AI ile Günü Özetle";
    }

    $("#storyNarrative").innerHTML = renderNarrativeMarkdown(
      story.narrative || "Bu gün için henüz kayıtlı aktivite yok."
    );

    // Offline gap chips
    const gaps = story.offline_gaps || [];
    const offlineRow = $("#storyOfflineRow");
    if (gaps.length > 0) {
      $("#offlineChips").innerHTML = gaps
        .map((g) => `<span class="offline-chip">${esc(g.start_hhmm)}–${esc(g.end_hhmm)} (${fmtDuration(g.duration_seconds)})</span>`)
        .join("");
      offlineRow.classList.remove("hidden");
    } else {
      offlineRow.classList.add("hidden");
    }

    // Content-first Interactive Donut/Pie Chart + Attention Topics list
    const topics = story.attention_topics || [];
    const topicsEl = $("#attentionTopicsList");
    const pieSvg = $("#attentionPieSvg");
    const pieCenterVal = $("#pieCenterVal");
    const pieCenterLbl = $("#pieCenterLbl");
    const defaultCenterVal = fmtDuration(story.total_screen_seconds || s.active_seconds || 0);
    const defaultCenterLbl = "Bilgisayar Süresi";

    const PIE_FALLBACK_PALETTE = ["#0a84ff", "#30d158", "#ff9f0a", "#bf5af2", "#ff375f", "#64d2ff", "#ffd60a", "#ff453a"];
    const usedCols = new Set();
    const coloredTopics = topics.map((t, i) => {
      let col = t.color || PIE_FALLBACK_PALETTE[i % PIE_FALLBACK_PALETTE.length];
      if (usedCols.has(col)) {
        col = PIE_FALLBACK_PALETTE.find((p) => !usedCols.has(p)) || PIE_FALLBACK_PALETTE[i % PIE_FALLBACK_PALETTE.length];
      }
      usedCols.add(col);
      return { ...t, displayColor: col };
    });

    const openTopicDrilldown = (t) => {
      const blocks = data.timeline?.topic_blocks || [];
      const match =
        (t.block_key && blocks.find((b) => b.block_key === t.block_key)) ||
        blocks.find((b) => b.topic_id === t.category) ||
        blocks[0];
      if (match) {
        state.highlightedTrackId = "__story__";
        const summaryPart = match.summary ? `${match.summary} · ` : "";
        openDrilldown({
          title: match.label,
          subtitle: `${summaryPart}${match.start_hhmm} – ${match.end_hhmm} · ${match.clip_count} içerik · Toplam ${fmtDuration(match.active_seconds)}`,
          clips: match.clips,
          trackColor: match.color,
          topicBlockKey: match.block_key,
        });
        $("#drilldownPanel").scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    };

    if (coloredTopics.length === 0) {
      pieSvg.innerHTML = `<circle cx="110" cy="110" r="80" fill="none" stroke="rgba(255,255,255,0.07)" stroke-width="34" />`;
      pieCenterVal.textContent = defaultCenterVal;
      pieCenterLbl.textContent = defaultCenterLbl;
      topicsEl.innerHTML = `<div class="muted small">Gün içinde 20+ dk aktivite biriktikçe pasta grafiği ve konu özetleri burada görünecek.</div>`;
    } else {
      const totalTopicSec = Math.max(1, coloredTopics.reduce((acc, t) => acc + (t.seconds || 0), 0));
      const radius = 80;
      const circ = 2 * Math.PI * radius;
      let accLen = 0;

      const slicesHtml = coloredTopics
        .map((t, idx) => {
          const frac = (t.seconds || 0) / totalTopicSec;
          const segLen = Math.max(4, frac * circ - (coloredTopics.length > 1 ? 2.5 : 0));
          const dashOffset = -accLen;
          accLen += frac * circ;
          return `
            <circle
              class="pie-slice"
              data-pidx="${idx}"
              cx="110" cy="110" r="${radius}"
              fill="none"
              stroke="${esc(t.displayColor)}"
              stroke-width="34"
              stroke-dasharray="${segLen.toFixed(2)} ${(circ - segLen).toFixed(2)}"
              stroke-dashoffset="${dashOffset.toFixed(2)}"
            />`;
        })
        .join("");

      pieSvg.innerHTML = `
        <circle cx="110" cy="110" r="${radius}" fill="none" stroke="rgba(255,255,255,0.05)" stroke-width="34" />
        ${slicesHtml}`;
      pieCenterVal.textContent = defaultCenterVal;
      pieCenterLbl.textContent = defaultCenterLbl;

      topicsEl.innerHTML = coloredTopics
        .map((t, idx) => {
          const pct = Math.round(((t.seconds || 0) / totalTopicSec) * 100);
          const rangesHtml = (t.time_ranges || []).length
            ? `<div class="attention-ranges">${t.time_ranges
                .map((r) => `<span class="attention-range-chip">🕒 ${esc(r)}</span>`)
                .join("")}</div>`
            : "";
          return `
            <div class="attention-card" data-tidx="${idx}" style="border-left:3.5px solid ${esc(t.displayColor)};" title="Zaman çizelgesinde detayını aç">
              <div class="attention-card-top">
                <div class="attention-title-wrap">
                  <span class="attention-icon">${esc(t.icon || "•")}</span>
                  <div style="min-width:0;">
                    <div class="attention-title">${esc(t.title)}</div>
                    ${t.detail ? `<div class="attention-detail">${esc(t.detail)}</div>` : ""}
                  </div>
                </div>
                <span class="attention-dur">${fmtDuration(t.seconds)} <span class="muted small">(%${pct})</span></span>
              </div>
              ${rangesHtml}
            </div>`;
        })
        .join("");

      const highlightIdx = (activeIdx) => {
        pieSvg.querySelectorAll(".pie-slice").forEach((sl) => {
          const idx = Number(sl.dataset.pidx);
          sl.classList.toggle("active", activeIdx === idx);
          sl.classList.toggle("dimmed", activeIdx !== null && activeIdx !== idx);
        });
        topicsEl.querySelectorAll(".attention-card").forEach((cd) => {
          cd.classList.toggle("active", activeIdx === Number(cd.dataset.tidx));
        });
        if (activeIdx === null) {
          pieCenterVal.textContent = defaultCenterVal;
          pieCenterLbl.textContent = defaultCenterLbl;
        } else {
          const t = coloredTopics[activeIdx];
          const pct = Math.round(((t.seconds || 0) / totalTopicSec) * 100);
          pieCenterVal.textContent = `${fmtDuration(t.seconds)}`;
          pieCenterLbl.textContent = `%${pct} · ${t.title}`;
        }
      };

      pieSvg.querySelectorAll(".pie-slice").forEach((sl) => {
        const idx = Number(sl.dataset.pidx);
        sl.addEventListener("mouseenter", () => highlightIdx(idx));
        sl.addEventListener("mouseleave", () => highlightIdx(null));
        sl.addEventListener("click", () => openTopicDrilldown(coloredTopics[idx]));
      });

      topicsEl.querySelectorAll(".attention-card").forEach((card) => {
        const idx = Number(card.dataset.tidx);
        card.addEventListener("mouseenter", () => highlightIdx(idx));
        card.addEventListener("mouseleave", () => highlightIdx(null));
        card.addEventListener("click", () => openTopicDrilldown(coloredTopics[idx]));
      });
    }

    // Secondary Activity Type & Apps/Platforms
    $("#longestBlockHint").textContent = s.longest_focus_seconds
      ? `En uzun odak: ${fmtDuration(s.longest_focus_seconds)}`
      : "En uzun odak: —";

    const actList = data.activity_breakdown || [];
    $("#activityStackedBar").innerHTML = actList
      .filter((a) => a.seconds > 0)
      .map(
        (a) =>
          `<div class="activity-bar-seg" style="width:${Math.max(2, a.pct)}%;background:${esc(a.color)}" title="${esc(a.label)}: ${fmtDuration(a.seconds)}"></div>`
      )
      .join("");

    $("#activityLegend").innerHTML = actList
      .map(
        (a) => `
        <div class="act-legend-item" data-act="${esc(a.key)}">
          <span class="act-legend-left">
            <span class="act-dot" style="background:${esc(a.color)}"></span>
            <span class="truncate">${esc(a.label)}</span>
          </span>
          <strong style="font-variant-numeric:tabular-nums;flex-shrink:0;">${fmtDuration(a.seconds)}</strong>
        </div>`
      )
      .join("");

    $("#activityLegend").querySelectorAll(".act-legend-item").forEach((el) => {
      el.addEventListener("click", () => {
        const key = el.dataset.act;
        setTimelineMode("activity");
        const tracks = data.timeline?.activity_tracks || [];
        const match = tracks.find((t) => t.track_id === key);
        if (match) {
          state.highlightedTrackId = key;
          renderPremiereTimeline(data.timeline);
          openDrilldown({
            title: match.name,
            subtitle: `Toplam ${fmtDuration(match.total_seconds)} · ${match.clips.length} oturum`,
            clips: match.clips,
            trackColor: match.color,
          });
        }
      });
    });

    // App/Platform Breakdown Card
    const apps = data.app_breakdown || [];
    const maxAppSec = Math.max(60, ...apps.map((a) => a.seconds || 0));
    const appListEl = $("#appBarsList");
    if (apps.length === 0) {
      appListEl.innerHTML = `<div class="muted small">Bu gün için henüz kayıt yok.</div>`;
    } else {
      appListEl.innerHTML = apps
        .map((a) => {
          const w = Math.max(4, Math.round((a.seconds / maxAppSec) * 100));
          const icon = a.track_id === "youtube" ? "▶ " : a.kind === "audio" ? "♪ " : "";
          return `
            <div class="app-bar-row" data-tid="${esc(a.track_id)}">
              <div class="app-bar-name" title="${esc(a.name)}">
                <span class="act-dot" style="background:${esc(a.color)}"></span>
                <span class="truncate">${icon}${esc(a.name)}</span>
              </div>
              <div class="app-bar-track">
                <div class="app-bar-fill" style="width:${w}%;background:${esc(a.color)}"></div>
              </div>
              <div class="app-bar-dur">${fmtDuration(a.seconds)}</div>
            </div>`;
        })
        .join("");

      appListEl.querySelectorAll(".app-bar-row").forEach((row) => {
        row.addEventListener("click", () => {
          const tid = row.dataset.tid;
          setTimelineMode("app");
          const tracks = data.timeline?.app_tracks || [];
          const match = tracks.find((t) => t.track_id === tid);
          if (match) {
            state.highlightedTrackId = tid;
            renderPremiereTimeline(data.timeline);
            openDrilldown({
              title: match.name,
              subtitle: `Gün boyunca toplam ${fmtDuration(match.total_seconds)} · ${match.clips.length} klip`,
              clips: match.clips,
              trackColor: match.color,
            });
          }
        });
      });
    }

    // 2. Premiere Pro Horizontal Multi-Track Timeline
    renderPremiereTimeline(data.timeline);

    // 3. Quiet Footer: Intention, Insights, Optional AI
    $("#intentionInput").value = data.reflection?.intention || "";
    if (data.reflection?.ai_analysis) {
      $("#aiAnalysisText").textContent = data.reflection.ai_analysis;
      $("#aiAnalysisBox").classList.remove("hidden");
    } else {
      $("#aiAnalysisBox").classList.add("hidden");
    }

    const ins = data.insights || [];
    $("#quietSummaryPreview").textContent = ins[0]?.title || "Açmak için tıkla";
    $("#insightsList").innerHTML = ins
      .map(
        (item) => `
      <div class="insight-item ${esc(item.kind)}">
        <div class="insight-title">${esc(item.title)}</div>
        <div class="insight-detail">${esc(item.detail)}</div>
      </div>`
      )
      .join("");
  }

  function setTimelineMode(mode) {
    state.timelineMode = mode;
    $$("#timelineModeSwitch .seg-btn").forEach((b) =>
      b.classList.toggle("active", b.dataset.mode === mode)
    );
    if (state.dayData?.timeline) {
      renderPremiereTimeline(state.dayData.timeline);
    }
  }

  let lastRenderedDetailMode = null;
  let lastRenderedRulerStep = null;

  function _rulerStepForZoom(z) {
    return z >= 6 ? 900 : z >= 2.75 ? 1800 : 3600;
  }

  function setTimelineZoom(zoomVal, anchorClientX = null) {
    const z = Math.max(1, Math.min(12, Math.round((Number(zoomVal) || 1) * 4) / 4));
    state.timelineZoom = z;
    const slider = $("#zoomSlider");
    if (slider) slider.value = String(z);
    $$(".zoom-btn").forEach((b) =>
      b.classList.toggle("active", Math.abs(Number(b.dataset.zoom) - z) < 0.25)
    );

    const tl = state.dayData?.timeline;
    if (!tl) return;

    const vp = $("#premiereViewport");
    const canvas = $("#premiereCanvas");
    if (!vp || !canvas) {
      renderPremiereTimeline(tl);
      return;
    }

    // Compute exact anchor ratio inside the timeline BEFORE zooming (cursor-locked or viewport-centered)
    const vpRect = vp.getBoundingClientRect();
    const anchorOffset =
      anchorClientX !== null
        ? Math.max(0, Math.min(vpRect.width, anchorClientX - vpRect.left))
        : vpRect.width / 2;
    const oldWidth = Math.max(1, canvas.scrollWidth);
    const anchorRatio = (vp.scrollLeft + anchorOffset) / oldWidth;

    const wantDetail = z >= 5;
    const wantStep = _rulerStepForZoom(z);

    if (wantDetail === lastRenderedDetailMode && wantStep === lastRenderedRulerStep) {
      // Fast 60fps path: NO DOM rebuild, ZERO lag, ZERO jump-to-start!
      canvas.style.width = `${(z * 100).toFixed(1)}%`;
      const newWidth = Math.max(1, canvas.scrollWidth);
      vp.scrollLeft = Math.max(0, anchorRatio * newWidth - anchorOffset);
    } else {
      // Threshold crossed (macro <-> detail or ruler sub-ticks): re-render once & preserve exact anchor
      renderPremiereTimeline(tl, { anchorRatio, anchorOffset });
    }
  }

  function renderPremiereTimeline(tl, scrollRestore = null) {
    const shell = $("#premiereShell");
    const tip = $("#premiereHoverTip");
    if (!tl) {
      shell.innerHTML = `<div class="muted small" style="padding:24px;">Bu gün için zaman çizelgesi verisi yok.</div>`;
      return;
    }

    // Preserve current viewport scroll ratio automatically if not explicitly passed
    const prevVp = $("#premiereViewport");
    const prevCanvas = $("#premiereCanvas");
    if (!scrollRestore && prevVp && prevCanvas && prevCanvas.scrollWidth > prevVp.clientWidth) {
      scrollRestore = {
        anchorRatio: (prevVp.scrollLeft + prevVp.clientWidth / 2) / Math.max(1, prevCanvas.scrollWidth),
        anchorOffset: prevVp.clientWidth / 2,
      };
    }

    const tracks = state.timelineMode === "activity" ? tl.activity_tracks || [] : tl.app_tracks || [];
    const topicBlocks = tl.topic_blocks || [];
    if (tracks.length === 0 && topicBlocks.length === 0) {
      shell.innerHTML = `<div class="muted small" style="padding:28px;text-align:center;width:100%;">Bu gün için henüz kayıtlı aktivite yok.</div>`;
      $("#drilldownPanel").classList.add("hidden");
      return;
    }

    const rangeStart = tl.range_start_sec;
    const rangeEnd = tl.range_end_sec;
    const span = Math.max(3600, rangeEnd - rangeStart);
    const zoom = state.timelineZoom || 1;
    const showIndividualClips = zoom >= 5;
    const stepSec = _rulerStepForZoom(zoom);
    lastRenderedDetailMode = showIndividualClips;
    lastRenderedRulerStep = stepSec;

    // Ruler ticks
    const ticksHtml = [];
    const gridHtml = [];
    for (let t = rangeStart; t <= rangeEnd; t += stepSec) {
      const leftPct = ((t - rangeStart) / span) * 100;
      const isHour = t % 3600 === 0;
      if (leftPct <= 99.5) {
        ticksHtml.push(
          `<div class="ruler-tick ${isHour ? "" : "minor"}" style="left:${leftPct.toFixed(3)}%">${secToHHMM(t)}</div>`
        );
        gridHtml.push(`<div class="grid-vline" style="left:${leftPct.toFixed(3)}%"></div>`);
      }
    }

    // Top Master Story Track ("★ Konu Akışı") — unifies cross-site research (e.g. bol.com + Amazon + YouTube -> PS4 Games)
    const storySidebar = `
      <div class="track-header story-header ${state.highlightedTrackId === "__story__" ? "active" : ""}" data-tid="__story__" title="Günün tüm konu bloklarını gör">
        <div class="track-color-bar" style="background:linear-gradient(180deg,#f97316,#ec4899,#60a5fa,#4ade80)"></div>
        <div class="track-header-info">
          <div class="track-header-name">★ Konu Akışı</div>
          <div class="track-header-dur">${topicBlocks.length} konu bloğu</div>
        </div>
      </div>`;

    const storyClipsHtml = topicBlocks
      .map((blk, bIdx) => {
        const leftPct = Math.max(0, ((blk.start_sec - rangeStart) / span) * 100);
        const widthPct = Math.max(0.45, ((blk.end_sec - blk.start_sec) / span) * 100);
        const bg = hexToRgba(blk.color || "#60a5fa", 0.78);
        const subText = `${blk.start_hhmm}–${blk.end_hhmm} · ${fmtDuration(blk.active_seconds)}`;
        return `
          <div
            class="tl-clip story-clip"
            data-story-idx="${bIdx}"
            style="left:${leftPct.toFixed(3)}%;width:${widthPct.toFixed(3)}%;background:${bg};border-left:4px solid ${esc(blk.color || "#60a5fa")};"
          >
            <span class="tl-clip-label">${esc(blk.label)}</span>
            <span class="tl-clip-sub">${esc(subText)}</span>
          </div>`;
      })
      .join("");
    const storyLane = `<div class="track-lane story-lane">${storyClipsHtml}</div>`;

    // Regular App / Activity Tracks
    const sidebarRows = tracks
      .map((tr) => {
        const icon =
          tr.track_id === "youtube"
            ? "▶ "
            : tr.kind === "audio"
            ? "♪ "
            : tr.kind === "ai"
            ? "✦ "
            : "";
        const isActive = state.highlightedTrackId === tr.track_id;
        return `
          <div class="track-header ${isActive ? "active" : ""}" data-tid="${esc(tr.track_id)}" title="Tüm ${esc(tr.name)} kliplerini aç">
            <div class="track-color-bar" style="background:${esc(tr.color)}"></div>
            <div class="track-header-info">
              <div class="track-header-name">${icon}${esc(tr.name)}</div>
              <div class="track-header-dur">${fmtDuration(tr.total_seconds)}</div>
            </div>
          </div>`;
      })
      .join("");

    const laneRows = tracks
      .map((tr, tIdx) => {
        const isAudio = tr.kind === "audio";
        const isHi = state.highlightedTrackId === tr.track_id;
        const items = showIndividualClips ? tr.clips || [] : tr.macro_blocks || [];

        const clipsHtml = items
          .map((item, cIdx) => {
            const leftPct = Math.max(0, ((item.start_sec - rangeStart) / span) * 100);
            const widthPct = Math.max(0.35, ((item.end_sec - item.start_sec) / span) * 100);
            const durSec = showIndividualClips ? item.duration_seconds : item.active_seconds;
            const label = showIndividualClips ? item.title : item.label;

            // Inside Chrome (or topic-tagged blocks), shift color by semantic topic!
            const useTopicColor =
              state.timelineMode === "app" &&
              (tr.track_id === "google_chrome" || Boolean(item.color));
            const baseHex =
              state.timelineMode === "activity"
                ? tr.color
                : useTopicColor
                ? item.color || item.topic_color || tr.color
                : tr.color;
            const bgColor = hexToRgba(baseHex, 0.72);
            const borderCol =
              state.timelineMode === "activity"
                ? tr.color
                : item.color || item.topic_color || item.dominant_color || item.intent_color || tr.color;

            let notchesHtml = "";
            if (!showIndividualClips && item.clips && item.clips.length > 1) {
              const blkSpan = Math.max(1, item.end_sec - item.start_sec);
              notchesHtml = item.clips
                .slice(1)
                .map((child) => {
                  const nPct = ((child.start_sec - item.start_sec) / blkSpan) * 100;
                  return `<span class="tl-clip-notch" style="left:${nPct.toFixed(1)}%"></span>`;
                })
                .join("");
            }

            const subLine = `${item.start_hhmm} · ${fmtDuration(durSec)}`;
            return `
              <div
                class="tl-clip"
                data-tidx="${tIdx}"
                data-cidx="${cIdx}"
                data-mode="${showIndividualClips ? "clip" : "macro"}"
                style="left:${leftPct.toFixed(3)}%;width:${widthPct.toFixed(3)}%;background:${bgColor};border-left:3.5px solid ${esc(borderCol)};"
              >
                ${notchesHtml}
                <span class="tl-clip-label">${esc(label)}</span>
                <span class="tl-clip-sub">${esc(subLine)}</span>
              </div>`;
          })
          .join("");

        return `<div class="track-lane ${isAudio ? "audio-lane" : ""} ${isHi ? "highlighted" : ""}">${clipsHtml}</div>`;
      })
      .join("");

    shell.innerHTML = `
      <div class="premiere-sidebar">
        <div class="premiere-corner">Katmanlar (${tracks.length + 1})</div>
        ${storySidebar}
        ${sidebarRows}
      </div>
      <div class="premiere-viewport" id="premiereViewport">
        <div class="premiere-canvas" id="premiereCanvas" style="width:${(zoom * 100).toFixed(1)}%;">
          <div class="time-ruler">${ticksHtml.join("")}</div>
          ${gridHtml.join("")}
          ${storyLane}
          ${laneRows}
          <div class="playhead-line" id="playheadLine"><span class="playhead-badge" id="playheadBadge">00:00</span></div>
        </div>
      </div>`;

    const vp = $("#premiereViewport");
    const canvas = $("#premiereCanvas");
    const playhead = $("#playheadLine");
    const playheadBadge = $("#playheadBadge");

    // Restore exact scroll anchor immediately (never jumps back to 00:00!)
    if (scrollRestore && canvas.scrollWidth > vp.clientWidth) {
      vp.scrollLeft = Math.max(0, scrollRestore.anchorRatio * canvas.scrollWidth - scrollRestore.anchorOffset);
    }

    // Smooth click-and-drag horizontal panning + live Premiere playhead
    let isPanning = false;
    let panDragged = false;
    let panStartX = 0;
    let panStartScroll = 0;

    vp.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      isPanning = true;
      panDragged = false;
      panStartX = e.clientX;
      panStartScroll = vp.scrollLeft;
      vp.classList.add("panning");
    });

    vp.addEventListener("mousemove", (e) => {
      if (isPanning) {
        const dx = e.clientX - panStartX;
        if (Math.abs(dx) > 4) panDragged = true;
        vp.scrollLeft = panStartScroll - dx;
      }
      const rect = canvas.getBoundingClientRect();
      const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
      const sec = rangeStart + (x / Math.max(1, rect.width)) * span;
      playhead.style.display = "block";
      playhead.style.left = `${x}px`;
      playheadBadge.textContent = secToHHMM(sec);
    });

    const endPan = () => {
      if (!isPanning) return;
      isPanning = false;
      vp.classList.remove("panning");
    };
    window.addEventListener("mouseup", endPan, { once: false });
    vp.addEventListener("mouseleave", () => {
      playhead.style.display = "none";
      endPan();
    });

    // Smooth cursor-anchored zoom with Mac trackpad pinch (ctrlKey) or Cmd+Scroll
    vp.addEventListener(
      "wheel",
      (e) => {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          const factor = e.deltaY < 0 ? 1.18 : 0.85;
          const nextZoom = Math.max(1, Math.min(12, state.timelineZoom * factor));
          setTimelineZoom(nextZoom, e.clientX);
        }
      },
      { passive: false }
    );

    // Click Story Topic Blocks
    shell.querySelectorAll("[data-story-idx]").forEach((el) => {
      const blk = topicBlocks[Number(el.dataset.storyIdx)];
      el.addEventListener("mouseenter", () => {
        const sitesStr = (blk.sites || []).length ? ` · ${blk.sites.join(", ")}` : "";
        tip.innerHTML = `
          <div><strong style="color:#fff;">${esc(blk.label)}</strong> · ${esc(blk.start_hhmm)}–${esc(blk.end_hhmm)}${esc(sitesStr)}</div>
          <div><strong style="color:#fff;">${fmtDuration(blk.active_seconds)}</strong> · ${blk.clip_count} içerik (tıkla, içine gir)</div>`;
        tip.classList.remove("hidden");
      });
      el.addEventListener("click", () => {
        if (panDragged) return;
        shell.querySelectorAll(".tl-clip.selected").forEach((x) => x.classList.remove("selected"));
        el.classList.add("selected");
        state.highlightedTrackId = "__story__";
        const summaryPart = blk.summary ? `${blk.summary} · ` : "";
        openDrilldown({
          title: blk.label,
          subtitle: `${summaryPart}${blk.start_hhmm} – ${blk.end_hhmm} · ${blk.clip_count} içerik · Toplam ${fmtDuration(blk.active_seconds)}`,
          clips: blk.clips,
          trackColor: blk.color,
          topicBlockKey: blk.block_key,
        });
      });
    });

    // Click track header → open full track drill-down
    shell.querySelectorAll(".track-header").forEach((hdr) => {
      hdr.addEventListener("click", () => {
        if (hdr.dataset.tid === "__story__") {
          const allStoryClips = topicBlocks.flatMap((b) => b.clips || []);
          state.highlightedTrackId = "__story__";
          openDrilldown({
            title: "★ Konu Akışı — Tüm Gün",
            subtitle: `${topicBlocks.length} konu bloğu · ${allStoryClips.length} içerik`,
            clips: allStoryClips,
            trackColor: "#7c8cff",
          });
          return;
        }
        const tr = tracks.find((t) => t.track_id === hdr.dataset.tid);
        if (!tr) return;
        state.highlightedTrackId = tr.track_id;
        renderPremiereTimeline(tl);
        openDrilldown({
          title: `${tr.name} — Tüm Gün`,
          subtitle: `Toplam ${fmtDuration(tr.total_seconds)} · ${tr.clips.length} klip`,
          clips: tr.clips,
          trackColor: tr.color,
        });
      });
    });

    // Hover & Click on App/Activity Clips / Macro Blocks
    shell.querySelectorAll(".tl-clip[data-tidx]").forEach((el) => {
      const tr = tracks[Number(el.dataset.tidx)];
      const isMacro = el.dataset.mode === "macro";
      const item = isMacro ? tr.macro_blocks[Number(el.dataset.cidx)] : tr.clips[Number(el.dataset.cidx)];

      el.addEventListener("mouseenter", () => {
        const dur = isMacro ? item.active_seconds : item.duration_seconds;
        const countStr = isMacro && item.clip_count > 1 ? ` · ${item.clip_count} içerik (tıkla, içine gir)` : " · Detay için tıkla";
        tip.innerHTML = `
          <div><strong style="color:#fff;">${esc(tr.name)}</strong> · ${esc(item.start_hhmm)}–${esc(item.end_hhmm)} · ${esc(isMacro ? item.label : item.title)}</div>
          <div><strong style="color:#fff;">${fmtDuration(dur)}</strong>${esc(countStr)}</div>`;
        tip.classList.remove("hidden");
      });

      el.addEventListener("click", () => {
        if (panDragged) return;
        shell.querySelectorAll(".tl-clip.selected").forEach((x) => x.classList.remove("selected"));
        el.classList.add("selected");
        state.highlightedTrackId = tr.track_id;

        const clipsToShow = isMacro ? item.clips : [item];
        const dur = isMacro ? item.active_seconds : item.duration_seconds;
        openDrilldown({
          title: `${isMacro ? item.label : item.title}`,
          subtitle: `${tr.name} · ${item.start_hhmm} – ${item.end_hhmm} · ${clipsToShow.length} içerik · Toplam ${fmtDuration(dur)}`,
          clips: clipsToShow,
          trackColor: item.color || tr.color,
        });
      });
    });
  }

  function openDrilldown({ title, subtitle, clips, trackColor, topicBlockKey = "" }) {
    state.selectedDrilldown = { title, subtitle, clips, trackColor, topicBlockKey };
    const panel = $("#drilldownPanel");
    $("#drilldownTitle").textContent = title;
    $("#drilldownSubtitle").textContent = subtitle;
    $("#renameTopicBtn").classList.toggle("hidden", !topicBlockKey);

    const totalSec = Math.max(1, clips.reduce((acc, c) => acc + (c.duration_seconds || 0), 0));

    // Nested Horizontal Sub-Timeline Strip (left-to-right flow of videos/pages inside block!)
    const strip = $("#subtimelineStrip");
    strip.innerHTML = clips
      .map((c, idx) => {
        const flexGrow = Math.max(1, Math.round((c.duration_seconds / totalSec) * 100));
        const col = c.topic_color || c.intent_color || trackColor || "#60a5fa";
        return `
          <div class="sub-clip" data-idx="${idx}" style="flex:${flexGrow} 0 auto;background:${hexToRgba(col, 0.3)};border-left:3px solid ${esc(col)};" title="${esc(c.title)}">
            <div class="sub-clip-title">${esc(c.title)}</div>
            <div class="sub-clip-meta">${esc(c.start_hhmm)} · ${fmtDuration(c.duration_seconds)}</div>
          </div>`;
      })
      .join("");

    // Detailed Clip List with Thumbnails (for YouTube), Intent Override, and +Dot
    const list = $("#drilldownClips");
    list.innerHTML = clips
      .map((c, idx) => {
        const opts = INTENT_OPTIONS.filter((o) => o.value !== "idle")
          .map((o) => `<option value="${o.value}" ${o.value === c.intent ? "selected" : ""}>${o.label}</option>`)
          .join("");
        const hasThumb = Boolean(c.thumbnail_url);
        const thumbHtml = hasThumb
          ? `<img class="yt-thumb" src="${esc(c.thumbnail_url)}" alt="" loading="lazy" />`
          : "";
        const shortBadge = c.is_short ? `<span class="mini-pill coral">Shorts</span>` : "";

        if (hasThumb) {
          return `
            <div class="yt-row" data-clip-row="${idx}">
              <div class="session-time">${esc(c.start_hhmm)}</div>
              ${thumbHtml}
              <div class="session-main">
                <div class="session-title" title="${esc(c.title)}">
                  ${c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener" style="color:inherit;text-decoration:none;">${esc(c.title)} ↗</a>` : esc(c.title)}
                </div>
                <div class="session-meta">
                  <span style="color:${esc(c.intent_color)}">● ${esc(c.intent_label)}</span>
                  <span>${esc(c.start_hhmm)}–${esc(c.end_hhmm)}</span>
                  ${shortBadge}
                </div>
              </div>
              <div class="session-dur">${fmtDuration(c.duration_seconds)}</div>
              <select class="intent-select dd-intent-select" data-skey="${esc(c.session_key)}">${opts}</select>
              <button class="btn btn-sm btn-ghost dd-promote-btn" data-idx="${idx}">+ Dot</button>
            </div>`;
        }

        return `
          <div class="session-row" data-clip-row="${idx}">
            <div class="session-time">${esc(c.start_hhmm)}</div>
            <div class="session-dot" style="background:${esc(c.intent_color || trackColor)}"></div>
            <div class="session-main">
              <div class="session-title" title="${esc(c.title)}">
                ${c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener" style="color:inherit;text-decoration:none;">${esc(c.title)} ↗</a>` : esc(c.title)}
              </div>
              <div class="session-meta">
                <span>${esc(c.domain || c.app_name || "")}</span>
                <span>${esc(c.start_hhmm)}–${esc(c.end_hhmm)}</span>
              </div>
            </div>
            <div class="session-dur">${fmtDuration(c.duration_seconds)}</div>
            <select class="intent-select dd-intent-select" data-skey="${esc(c.session_key)}">${opts}</select>
            <button class="btn btn-sm btn-ghost dd-promote-btn" data-idx="${idx}">+ Dot</button>
          </div>`;
      })
      .join("");

    // Clicking a clip in the horizontal sub-timeline scrolls to it in the list
    strip.querySelectorAll(".sub-clip").forEach((sc) => {
      sc.addEventListener("click", () => {
        const target = list.querySelector(`[data-clip-row="${sc.dataset.idx}"]`);
        if (target) {
          target.scrollIntoView({ behavior: "smooth", block: "nearest" });
          target.style.borderColor = "var(--accent)";
          setTimeout(() => (target.style.borderColor = ""), 1200);
        }
      });
    });

    list.querySelectorAll(".dd-intent-select").forEach((sel) => {
      sel.addEventListener("change", async () => {
        try {
          await api("/api/intent-override", {
            method: "POST",
            body: JSON.stringify({
              day: state.selectedDay,
              session_key: sel.dataset.skey,
              intent: sel.value,
            }),
          });
          showToast("Aktivite tipi güncellendi");
          await loadDay(state.selectedDay);
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    list.querySelectorAll(".dd-promote-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const c = clips[Number(btn.dataset.idx)];
        openDotModal({
          title: c.title,
          source_url: c.url,
          source_type: c.source_type || (c.thumbnail_url ? "video" : "note"),
          tags: (c.suggested_tags || []).join(", "),
          candidate_key: c.session_key,
          duration_seconds: c.duration_seconds,
          summary: `${c.app_name || ""} · ${c.start_hhmm}–${c.end_hhmm} (${fmtDuration(c.duration_seconds)})`,
        });
      });
    });

    panel.classList.remove("hidden");
  }

  // ---------- Daily Focus Bottle, Plan & To-Do List ----------
  const TASK_CAT_LABELS = {
    study: { label: "Ders", icon: "📐", color: "#30d158" },
    coding: { label: "Kodlama", icon: "💻", color: "#0a84ff" },
    project: { label: "Proje", icon: "🚀", color: "#bf5af2" },
    reading: { label: "Okuma", icon: "📚", color: "#ff9f0a" },
    personal: { label: "Kişisel", icon: "✨", color: "#64d2ff" },
  };

  function fmtHoursMin(mins) {
    const m = Math.max(0, Math.round(mins || 0));
    const h = Math.floor(m / 60);
    const rem = m % 60;
    if (h === 0) return `${rem} dk`;
    return rem === 0 ? `${h} sa` : `${h} sa ${rem} dk`;
  }

  async function loadPlan(dayStr) {
    const d = dayStr || state.selectedDay;
    if (!d) return;
    const data = await api(`/api/plan?date=${encodeURIComponent(d)}`);
    state.planData = data;
    renderPlanView(data);
  }

  function renderPlanView(data) {
    if (!data) return;
    const plan = data.plan || { target_minutes: 240, reward_note: "" };
    const b = data.bottle || {};
    const tasks = data.tasks || [];

    const fillPct = Math.max(0, Math.min(100, Number(b.fill_pct || 0)));
    const rawPct = Math.round(Number(b.raw_pct || 0));
    const targetMins = Number(plan.target_minutes || 240);
    const focusSec = Number(b.focus_seconds || 0);
    const remainingSec = Number(b.remaining_seconds || 0);
    const goalReached = Boolean(b.goal_reached);

    // Update top nav badge
    const navBadge = $("#planBottleBadge");
    if (navBadge) {
      navBadge.textContent = goalReached ? "✓" : `${Math.round(fillPct)}%`;
      navBadge.classList.toggle("goal-done", goalReached);
    }

    // Bottle SVG liquid level: cavity y=340 (bottom) to y=96 (top of bottle body), wave top ~14px in group
    const liquidGroup = $("#bottleLiquidGroup");
    if (liquidGroup) {
      const yEmpty = 338;
      const yFull = 84;
      const translateY = yEmpty - (fillPct / 100) * (yEmpty - yFull);
      liquidGroup.style.transform = `translateY(${translateY.toFixed(1)}px)`;
    }

    // Dynamic liquid gradient shift (Apple Cyan -> Aqua -> Glowing Emerald when full!)
    const sTop = $("#waterStopTop");
    const sBot = $("#waterStopBot");
    const bTop = $("#waterBackTop");
    const bBot = $("#waterBackBot");
    if (sTop && sBot && bTop && bBot) {
      if (goalReached) {
        sTop.setAttribute("stop-color", "#4ade80");
        sBot.setAttribute("stop-color", "#16a34a");
        bTop.setAttribute("stop-color", "#86efac");
        bBot.setAttribute("stop-color", "#22c55e");
      } else if (fillPct >= 55) {
        sTop.setAttribute("stop-color", "#38bdf8");
        sBot.setAttribute("stop-color", "#0ea5e9");
        bTop.setAttribute("stop-color", "#67e8f9");
        bBot.setAttribute("stop-color", "#0284c7");
      } else {
        sTop.setAttribute("stop-color", "#60a5fa");
        sBot.setAttribute("stop-color", "#0a84ff");
        bTop.setAttribute("stop-color", "#93c5fd");
        bBot.setAttribute("stop-color", "#2563eb");
      }
    }

    // Dynamic hour graduation ticks on right side of glass bottle
    const ticksGroup = $("#bottleTicksGroup");
    if (ticksGroup) {
      const totalHours = targetMins / 60;
      const tickCount = Math.min(8, Math.max(2, Math.round(totalHours)));
      const ticksHtml = [];
      for (let i = 1; i <= tickCount; i++) {
        const frac = i / tickCount;
        const ty = 334 - frac * 222;
        const hrsVal = (totalHours * frac);
        const lbl = Number.isInteger(hrsVal) ? `${hrsVal} sa` : `${hrsVal.toFixed(1)} sa`;
        const isReached = fillPct >= frac * 100 - 1;
        ticksHtml.push(`
          <line x1="194" y1="${ty.toFixed(1)}" x2="203" y2="${ty.toFixed(1)}"
                stroke="${isReached ? "#64d2ff" : "rgba(255,255,255,0.22)"}" stroke-width="${isReached ? "1.8" : "1.2"}" />
          <text x="208" y="${(ty + 3.5).toFixed(1)}"
                fill="${isReached ? "#ffffff" : "rgba(255,255,255,0.45)"}"
                font-size="10.5" font-weight="${isReached ? "600" : "500"}"
                font-family="-apple-system, BlinkMacSystemFont, sans-serif">${esc(lbl)}</text>
        `);
      }
      ticksGroup.innerHTML = ticksHtml.join("");
    }

    // Readouts & Status Banner
    const pctPill = $("#bottlePctPill");
    if (pctPill) {
      pctPill.textContent = `%${rawPct}`;
      pctPill.classList.toggle("done", goalReached);
    }
    const daySub = $("#bottleDaySubtitle");
    if (daySub) {
      daySub.textContent = `${formatDayTr(data.day)} · Verimli çalıştıkça şişen otomatik dolar`;
    }
    if ($("#bottleFocusVal")) $("#bottleFocusVal").textContent = fmtDuration(focusSec);
    if ($("#bottleTargetSub")) $("#bottleTargetSub").textContent = `/ ${fmtHoursMin(targetMins)} hedef`;
    if ($("#planTargetLabel")) $("#planTargetLabel").textContent = fmtHoursMin(targetMins);
    if ($("#planTargetSlider")) $("#planTargetSlider").value = String(targetMins);

    $$("#goalPresetPills .pill").forEach((p) => {
      p.classList.toggle("active", Number(p.dataset.mins) === targetMins);
    });

    const banner = $("#bottleStatusBanner");
    if (banner) {
      banner.classList.toggle("unlocked", goalReached);
      const rewardTxt = (plan.reward_note || "").trim();
      if (goalReached) {
        const extraSec = Math.max(0, focusSec - targetMins * 60);
        const extraNote = extraSec >= 300 ? ` (+${fmtDuration(extraSec)} ekstra odak!)` : "";
        banner.innerHTML = `
          <strong>🎉 Şişe Doldu! Serbest Zaman Kilidi Açıldı${esc(extraNote)}</strong>
          <div style="margin-top:3px;font-size:12.5px;opacity:0.9;">
            ${rewardTxt ? `Ödülün hazır: <strong>${esc(rewardTxt)}</strong>` : "Bugünkü çalışma hedefini tamamladın — artık gönül rahatlığıyla dinlenebilirsin."}
          </div>`;
      } else {
        const driftSec = Number(b.drift_seconds || 0);
        const driftHint =
          driftSec >= 1800
            ? `<div style="margin-top:3px;font-size:12px;color:#ffb340;">⚠ Şişe dolmadan önce ${fmtDuration(driftSec)} dikkat dağılması oldu — önce şişeyi doldur!</div>`
            : `<div style="margin-top:3px;font-size:12px;opacity:0.8;">Önce verimli işlerini bitir, şişe %100 dolunca serbest zamanın tadını çıkar.</div>`;
        banner.innerHTML = `
          <strong>🔒 Serbest Zaman Kilidine ${fmtDuration(remainingSec)} kaldı</strong>
          ${driftHint}`;
      }
    }

    // What poured water into the bottle today
    const contribEl = $("#bottleContributors");
    if (contribEl) {
      const contribs = b.contributors || [];
      if (contribs.length === 0) {
        contribEl.innerHTML = `<div class="muted small">Bu gün henüz verimli çalışma / öğrenme oturumu kaydedilmedi. Ders çalışmaya veya kodlamaya başladığında şişen kendiliğinden dolacak.</div>`;
      } else {
        const maxC = Math.max(1, contribs[0].seconds || 1);
        contribEl.innerHTML = contribs
          .map((c) => {
            const w = Math.max(8, Math.round((c.seconds / maxC) * 100));
            return `
              <div class="bottle-contrib-row">
                <div class="bottle-contrib-top">
                  <span class="bottle-contrib-title" title="${esc(c.title)}">${esc(c.title)}</span>
                  <span class="bottle-contrib-dur">+${fmtDuration(c.seconds)}</span>
                </div>
                <div class="bottle-contrib-track">
                  <div class="bottle-contrib-fill" style="width:${w}%"></div>
                </div>
              </div>`;
          })
          .join("");
      }
    }

    // Plan intention & reward inputs (avoid overwriting if user is actively typing in them)
    const intInput = $("#planIntentionInput");
    if (intInput && document.activeElement !== intInput) {
      intInput.value = data.intention || "";
    }
    const rewInput = $("#planRewardInput");
    if (rewInput && document.activeElement !== rewInput) {
      rewInput.value = plan.reward_note || "";
    }

    // Carry-over button
    const carryBtn = $("#carryOverTasksBtn");
    if (carryBtn) {
      const prevCnt = Number(data.prev_unfinished_count || 0);
      carryBtn.classList.toggle("hidden", prevCnt === 0);
      carryBtn.textContent = `↩ Dünden Kalanları Taşı (${prevCnt})`;
    }

    // Tasks progress label & list
    const doneCount = tasks.filter((t) => t.completed).length;
    const plannedMins = tasks.reduce((acc, t) => acc + Number(t.target_minutes || 0), 0);
    const progEl = $("#tasksProgressLabel");
    if (progEl) {
      if (tasks.length === 0) {
        progEl.textContent = "Bugün bitirmek istediğin 3–5 net görevi ekle";
      } else {
        const planPart = plannedMins > 0 ? ` · Toplam plan: ${fmtHoursMin(plannedMins)}` : "";
        progEl.textContent = `${doneCount} / ${tasks.length} tamamlandı${planPart}`;
      }
    }

    const listEl = $("#planTasksList");
    if (listEl) {
      if (tasks.length === 0) {
        listEl.innerHTML = `
          <div class="tasks-empty">
            Henüz görev eklenmedi. Yukarıdan bugünkü ders, kodlama veya proje görevlerini ekleyip şişeni doldurmaya başla!
          </div>`;
      } else {
        listEl.innerHTML = tasks
          .map((t) => {
            const cat = TASK_CAT_LABELS[t.category] || TASK_CAT_LABELS.study;
            const isHigh = t.priority === "high";
            return `
              <div class="task-row ${t.completed ? "done" : ""} ${isHigh ? "high-prio" : ""}" data-tid="${t.id}">
                <button class="task-check-btn ${t.completed ? "checked" : ""}" title="${t.completed ? "Tamamlanmadı yap" : "Tamamlandı işaretle"}">
                  ${t.completed ? "✓" : ""}
                </button>
                <div class="task-main">
                  <div class="task-title">${esc(t.title)}</div>
                  <div class="task-meta">
                    <span class="task-cat-pill" style="color:${cat.color};border-color:${hexToRgba(cat.color, 0.32)};background:${hexToRgba(cat.color, 0.1)};">
                      ${cat.icon} ${esc(cat.label)}
                    </span>
                    ${t.target_minutes > 0 ? `<span class="task-dur-pill">⏱ ${fmtHoursMin(t.target_minutes)}</span>` : ""}
                  </div>
                </div>
                <button class="task-icon-btn task-prio-btn ${isHigh ? "active" : ""}" title="Öncelikli yap / kaldır">★</button>
                <button class="task-icon-btn task-del-btn" title="Görevi sil">✕</button>
              </div>`;
          })
          .join("");

        listEl.querySelectorAll(".task-row").forEach((row) => {
          const tid = Number(row.dataset.tid);
          const task = tasks.find((x) => x.id === tid);
          if (!task) return;

          row.querySelector(".task-check-btn")?.addEventListener("click", async () => {
            try {
              await api(`/api/tasks/${tid}`, {
                method: "PUT",
                body: JSON.stringify({ completed: !task.completed }),
              });
              await loadPlan(state.selectedDay);
            } catch (err) {
              showToast(err.message);
            }
          });

          row.querySelector(".task-prio-btn")?.addEventListener("click", async () => {
            try {
              await api(`/api/tasks/${tid}`, {
                method: "PUT",
                body: JSON.stringify({ priority: task.priority === "high" ? "normal" : "high" }),
              });
              await loadPlan(state.selectedDay);
            } catch (err) {
              showToast(err.message);
            }
          });

          row.querySelector(".task-del-btn")?.addEventListener("click", async () => {
            try {
              await api(`/api/tasks/${tid}`, { method: "DELETE" });
              await loadPlan(state.selectedDay);
            } catch (err) {
              showToast(err.message);
            }
          });
        });
      }
    }
  }

  // ---------- Jump From Any Dot Consumption Log Straight Into Timeline ----------
  function _hhmmToSec(str) {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(str || "").trim());
    if (!m) return -1;
    return Number(m[1]) * 3600 + Number(m[2]) * 60;
  }

  function formatDayTr(isoDay) {
    const parts = String(isoDay || "").split("-");
    if (parts.length !== 3) return isoDay || "";
    const months = ["", "Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"];
    const d = Number(parts[2]);
    const mo = months[Number(parts[1])] || parts[1];
    return `${d} ${mo} ${parts[0]}`;
  }

  async function jumpToConsumptionLog(dayStr, startHhmm = "", focusTitle = "") {
    if (!dayStr) return;
    switchView("timeline");
    await loadDay(dayStr, true);
    renderDayPicker();

    const tl = state.dayData?.timeline;
    if (!tl) return;

    const targetSec = _hhmmToSec(startHhmm);
    const topicBlocks = tl.topic_blocks || [];
    let matchedBlock = null;

    if (targetSec >= 0 && topicBlocks.length > 0) {
      matchedBlock = topicBlocks.find(
        (b) => targetSec >= (b.start_sec - 300) && targetSec <= (b.end_sec + 300)
      );
      if (!matchedBlock) {
        // Nearest block by time
        matchedBlock = topicBlocks.reduce((best, cur) => {
          const dBest = Math.abs((best.start_sec + best.end_sec) / 2 - targetSec);
          const dCur = Math.abs((cur.start_sec + cur.end_sec) / 2 - targetSec);
          return dCur < dBest ? cur : best;
        }, topicBlocks[0]);
      }
    }

    if (matchedBlock) {
      openDrilldown({
        title: matchedBlock.label,
        subtitle: `${dayStr} · ${matchedBlock.start_hhmm}–${matchedBlock.end_hhmm} · ${matchedBlock.clip_count} içerik · ${fmtDuration(matchedBlock.active_seconds)}`,
        clips: matchedBlock.clips || [],
        trackColor: matchedBlock.color,
        topicBlockKey: matchedBlock.block_key,
      });
      const ddPanel = $("#drilldownPanel");
      if (ddPanel) {
        setTimeout(() => {
          ddPanel.scrollIntoView({ behavior: "smooth", block: "center" });
          // Highlight the exact matching clip row if title or start_hhmm matches
          if (focusTitle || startHhmm) {
            const rows = ddPanel.querySelectorAll("[data-clip-row]");
            const lowTitle = (focusTitle || "").toLowerCase().slice(0, 28);
            for (const row of rows) {
              const txt = row.textContent.toLowerCase();
              if ((startHhmm && txt.includes(startHhmm)) || (lowTitle && txt.includes(lowTitle))) {
                row.scrollIntoView({ behavior: "smooth", block: "nearest" });
                row.style.borderColor = "#0a84ff";
                row.style.background = "rgba(10, 132, 255, 0.16)";
                setTimeout(() => {
                  row.style.borderColor = "";
                  row.style.background = "";
                }, 2600);
                break;
              }
            }
          }
        }, 120);
      }
    }
    showToast(`${formatDayTr(dayStr)}${startHhmm ? ` · ${startHhmm}` : ""} tüketim loguna gidildi`);
  }

  // ---------- Obsidian-Grade Interactive Force-Directed Dot Graph ----------
  const graphEngine = (() => {
    let canvas, ctx, wrapEl;
    let width = 800, height = 560;
    let nodes = [];
    let links = [];
    let rafId = null;

    // Camera transform (smooth interpolation targets)
    let camX = 0, camY = 0, zoom = 1;
    let targetCamX = null, targetCamY = null, targetZoom = null;
    let alpha = 1.0;

    let hoveredId = null;
    let draggingNode = null;
    let isPanning = false;
    let panStartX = 0, panStartY = 0;
    let dragMoved = false;

    function init() {
      canvas = $("#dotGraphCanvas");
      wrapEl = $("#canvasWrap");
      if (!canvas) return;
      ctx = canvas.getContext("2d");

      window.addEventListener("resize", resize);
      if (typeof ResizeObserver !== "undefined" && wrapEl) {
        const ro = new ResizeObserver(() => resize());
        ro.observe(wrapEl);
      }

      canvas.addEventListener("mousedown", onMouseDown);
      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onMouseUp);
      canvas.addEventListener("wheel", onWheel, { passive: false });
    }

    function resize() {
      if (!canvas || !wrapEl) return;
      const rect = wrapEl.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 20) return;
      width = rect.width;
      height = rect.height;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function screenToWorld(sx, sy) {
      return {
        x: (sx - width / 2 - camX) / zoom,
        y: (sy - height / 2 - camY) / zoom,
      };
    }

    function setData(rawNodes, rawLinks) {
      const oldPos = new Map(nodes.map((n) => [n.id, { x: n.x, y: n.y, vx: n.vx, vy: n.vy }]));
      const degree = new Map();
      rawLinks.forEach((l) => {
        degree.set(l.source, (degree.get(l.source) || 0) + 1);
        degree.set(l.target, (degree.get(l.target) || 0) + 1);
      });

      const hadPrev = oldPos.size > 0;
      const goldenAngle = 2.399963229728653;

      nodes = rawNodes.map((n, i) => {
        const prev = oldPos.get(n.id);
        // Phyllotaxis spiral initial layout avoids clumping/explosions
        const r = 42 * Math.sqrt(i + 1);
        const angle = i * goldenAngle;
        const deg = degree.get(n.id) || 0;
        const totalMin = Math.max(0, (n.total_seconds || n.duration_seconds || 0) / 60);
        const radius = Math.min(20, 6.5 + Math.min(6.5, deg * 1.15) + Math.min(7, Math.sqrt(totalMin) * 0.55));
        return {
          ...n,
          x: prev ? prev.x : Math.cos(angle) * r,
          y: prev ? prev.y : Math.sin(angle) * r,
          vx: prev ? prev.vx * 0.3 : 0,
          vy: prev ? prev.vy * 0.3 : 0,
          degree: deg,
          radius,
        };
      });

      const nodeMap = new Map(nodes.map((n) => [n.id, n]));
      links = rawLinks
        .filter((l) => nodeMap.has(l.source) && nodeMap.has(l.target))
        .map((l) => ({ ...l, sNode: nodeMap.get(l.source), tNode: nodeMap.get(l.target) }));

      alpha = hadPrev ? 0.55 : 1.0;

      // Pre-warm physics synchronously on initial load so the graph opens already settled & framed!
      if (!hadPrev && nodes.length > 0) {
        for (let step = 0; step < 90; step++) {
          tick(true);
        }
        alpha = 0.25;
      }
    }

    function fitToView() {
      if (nodes.length === 0 || width < 40 || height < 40) {
        camX = 0; camY = 0; zoom = 1;
        targetCamX = null; targetCamY = null; targetZoom = null;
        return;
      }
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const n of nodes) {
        minX = Math.min(minX, n.x - 60);
        maxX = Math.max(maxX, n.x + 60);
        minY = Math.min(minY, n.y - 40);
        maxY = Math.max(maxY, n.y + 50);
      }
      const spanX = Math.max(180, maxX - minX);
      const spanY = Math.max(180, maxY - minY);
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      const nextZoom = Math.max(0.42, Math.min(1.35, Math.min((width - 80) / spanX, (height - 80) / spanY)));
      zoom = nextZoom;
      camX = -cx * nextZoom;
      camY = -cy * nextZoom;
      targetCamX = null;
      targetCamY = null;
      targetZoom = null;
    }

    function focusNode(dotId) {
      const n = nodes.find((x) => x.id === dotId);
      if (!n) return;
      targetZoom = Math.max(zoom, 1.05);
      targetCamX = -n.x * targetZoom;
      targetCamY = -n.y * targetZoom;
    }

    function nodeMatchesFilter(n) {
      if (state.activeTagFilter && !(n.tags || []).includes(state.activeTagFilter)) {
        return false;
      }
      if (state.graphSearch) {
        const q = state.graphSearch.toLowerCase();
        const logsHay = (n.logs || []).map((lg) => `${lg.title} ${lg.source}`).join(" ");
        const hay = `${n.title} ${n.recall_note || ""} ${n.summary || ""} ${logsHay} ${(n.tags || []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }

    function tick(prewarm = false) {
      const N = nodes.length;
      if (N === 0) return;
      if (!prewarm && alpha < 0.004 && !draggingNode) return;

      const strength = Math.max(0.12, alpha);

      // Clamped repulsion (never explodes off-screen!)
      for (let i = 0; i < N; i++) {
        for (let j = i + 1; j < N; j++) {
          const a = nodes[i];
          const b = nodes[j];
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < 1) {
            dx = (i % 2 === 0 ? 1 : -1) * 0.5;
            dy = (j % 2 === 0 ? 1 : -1) * 0.5;
            dist = 1;
          }
          const effDist = Math.max(32, dist);
          const minSep = a.radius + b.radius + 54;
          let force = (3600 / (effDist * effDist)) * strength;
          if (dist < minSep) {
            force += (minSep - dist) * 0.08 * strength;
          }
          force = Math.min(8, force);
          const fx = (dx / dist) * force;
          const fy = (dy / dist) * force;
          if (draggingNode !== a) { a.vx -= fx; a.vy -= fy; }
          if (draggingNode !== b) { b.vx += fx; b.vy += fy; }
        }
      }

      // Spring attraction on links (stronger for AI semantic links)
      for (const l of links) {
        const a = l.sNode;
        const b = l.tNode;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const targetDist = l.type === "ai" ? 118 : l.type === "manual" ? 125 : 158;
        const k = l.type === "ai" ? 0.022 : 0.012;
        const force = Math.max(-6, Math.min(6, (dist - targetDist) * k * strength));
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        if (draggingNode !== a) { a.vx += fx; a.vy += fy; }
        if (draggingNode !== b) { b.vx -= fx; b.vy -= fy; }
      }

      // Gentle center gravity + velocity clamping + cooling
      const maxV = 10;
      for (const n of nodes) {
        if (draggingNode === n) continue;
        n.vx += -n.x * 0.0055 * strength;
        n.vy += -n.y * 0.0055 * strength;
        n.vx *= 0.82;
        n.vy *= 0.82;
        const speed = Math.sqrt(n.vx * n.vx + n.vy * n.vy);
        if (speed > maxV) {
          n.vx = (n.vx / speed) * maxV;
          n.vy = (n.vy / speed) * maxV;
        }
        n.x += n.vx;
        n.y += n.vy;
      }

      if (!draggingNode) {
        alpha *= prewarm ? 0.985 : 0.988;
      }
    }

    function stepCamera() {
      if (targetCamX !== null) {
        camX += (targetCamX - camX) * 0.14;
        camY += (targetCamY - camY) * 0.14;
        if (targetZoom !== null) zoom += (targetZoom - zoom) * 0.14;
        if (Math.abs(targetCamX - camX) < 0.6 && Math.abs(targetCamY - camY) < 0.6) {
          camX = targetCamX;
          camY = targetCamY;
          if (targetZoom !== null) zoom = targetZoom;
          targetCamX = null;
          targetCamY = null;
          targetZoom = null;
        }
      }
    }

    function drawRoundedRect(x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
    }

    function draw() {
      if (!ctx) return;
      ctx.clearRect(0, 0, width, height);

      if (nodes.length === 0) {
        ctx.fillStyle = "rgba(255,255,255,0.45)";
        ctx.font = "500 14px -apple-system, BlinkMacSystemFont, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("İkinci Beyin arka planda otomatik hazırlanıyor...", width / 2, height / 2);
        return;
      }

      ctx.save();
      ctx.translate(width / 2 + camX, height / 2 + camY);
      ctx.scale(zoom, zoom);

      const focusId = hoveredId || state.selectedDotId;
      const connectedSet = new Set();
      if (focusId) {
        connectedSet.add(focusId);
        links.forEach((l) => {
          if (l.source === focusId) connectedSet.add(l.target);
          if (l.target === focusId) connectedSet.add(l.source);
        });
      }

      // 1. Draw links (Obsidian aesthetic: Apple Blue for AI semantic links, Purple manual, subtle Silver tags)
      for (const l of links) {
        const a = l.sNode;
        const b = l.tNode;
        const bothMatch = nodeMatchesFilter(a) && nodeMatchesFilter(b);
        const isHighlighted = focusId && (l.source === focusId || l.target === focusId);

        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        if (l.type === "ai") {
          if (isHighlighted) {
            ctx.strokeStyle = "rgba(10, 132, 255, 0.95)";
            ctx.lineWidth = 2.2 / Math.max(0.7, zoom);
          } else if (focusId) {
            ctx.strokeStyle = "rgba(10, 132, 255, 0.08)";
            ctx.lineWidth = 1;
          } else {
            ctx.strokeStyle = bothMatch ? "rgba(10, 132, 255, 0.45)" : "rgba(10, 132, 255, 0.06)";
            ctx.lineWidth = 1.45;
          }
        } else if (l.type === "manual") {
          if (isHighlighted) {
            ctx.strokeStyle = "rgba(191, 90, 242, 0.92)";
            ctx.lineWidth = 2.0 / Math.max(0.7, zoom);
          } else {
            ctx.strokeStyle = bothMatch && !focusId ? "rgba(191, 90, 242, 0.35)" : "rgba(191, 90, 242, 0.06)";
            ctx.lineWidth = 1.2;
          }
        } else {
          if (isHighlighted) {
            ctx.strokeStyle = "rgba(161, 161, 170, 0.65)";
            ctx.lineWidth = 1.3;
          } else {
            ctx.strokeStyle = bothMatch && !focusId ? "rgba(161, 161, 170, 0.16)" : "rgba(161, 161, 170, 0.04)";
            ctx.lineWidth = 0.9;
          }
        }
        ctx.stroke();
      }

      // 2. Draw nodes
      for (const n of nodes) {
        const matches = nodeMatchesFilter(n);
        const isSelected = n.id === state.selectedDotId;
        const isHovered = n.id === hoveredId;
        const isNeighbor = focusId && connectedSet.has(n.id);
        const isDimmed = !matches || (focusId && !isNeighbor);

        const baseColor = TYPE_COLORS[n.source_type] || "#0a84ff";
        ctx.globalAlpha = isDimmed ? 0.16 : 1;

        // Soft outer obsidian glow
        if (isSelected || isHovered || (n.degree >= 3 && !isDimmed)) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, n.radius + (isSelected || isHovered ? 9 : 4), 0, Math.PI * 2);
          ctx.fillStyle = isSelected || isHovered ? "rgba(10, 132, 255, 0.28)" : hexToRgba(baseColor, 0.14);
          ctx.fill();
        }

        ctx.beginPath();
        ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
        ctx.fillStyle = baseColor;
        ctx.fill();

        if (isSelected || isHovered) {
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = isSelected ? 2.4 : 1.6;
          ctx.stroke();
        }

        // Crisp readable labels (Obsidian-style: always visible on hover/select/neighbor or zoomed-in)
        const showLabel = isSelected || isHovered || isNeighbor || zoom >= 0.62 || n.radius >= 11;
        if (showLabel && !isDimmed) {
          const shortLabel = n.title.length > 32 ? n.title.slice(0, 30) + "…" : n.title;
          const fontSize = isSelected || isHovered ? 12.5 : 11;
          ctx.font = `${isSelected || isHovered ? "600" : "500"} ${fontSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
          ctx.textAlign = "center";
          const ly = n.y + n.radius + 15;

          if (isSelected || isHovered) {
            const tw = ctx.measureText(shortLabel).width;
            ctx.fillStyle = "rgba(18, 20, 26, 0.88)";
            drawRoundedRect(n.x - tw / 2 - 7, ly - fontSize, tw + 14, fontSize + 7, 6);
            ctx.fill();
            ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
            ctx.lineWidth = 0.8;
            ctx.stroke();
            ctx.fillStyle = "#ffffff";
          } else {
            ctx.fillStyle = isNeighbor ? "#f2f2f7" : "rgba(229, 229, 234, 0.82)";
          }
          ctx.fillText(shortLabel, n.x, ly);
        }
        ctx.globalAlpha = 1;
      }

      ctx.restore();
    }

    function loop() {
      if (state.currentView !== "graph") {
        rafId = null;
        return;
      }
      tick(false);
      stepCamera();
      draw();
      rafId = requestAnimationFrame(loop);
    }

    function start() {
      if (!rafId) rafId = requestAnimationFrame(loop);
    }

    function hitTest(mx, my) {
      const w = screenToWorld(mx, my);
      for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i];
        const dx = w.x - n.x;
        const dy = w.y - n.y;
        const hitR = n.radius + 8 / Math.max(0.6, zoom);
        if (dx * dx + dy * dy <= hitR * hitR) {
          return n;
        }
      }
      return null;
    }

    function getCanvasCoords(e) {
      const rect = canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    }

    function onMouseDown(e) {
      const pos = getCanvasCoords(e);
      const hit = hitTest(pos.x, pos.y);
      dragMoved = false;
      targetCamX = null;
      targetCamY = null;
      targetZoom = null;
      if (hit) {
        draggingNode = hit;
        alpha = Math.max(alpha, 0.35);
      } else {
        isPanning = true;
        panStartX = e.clientX - camX;
        panStartY = e.clientY - camY;
      }
    }

    function onMouseMove(e) {
      if (state.currentView !== "graph") return;
      const pos = getCanvasCoords(e);
      if (draggingNode) {
        dragMoved = true;
        const w = screenToWorld(pos.x, pos.y);
        draggingNode.x = w.x;
        draggingNode.y = w.y;
        draggingNode.vx = 0;
        draggingNode.vy = 0;
        return;
      }
      if (isPanning) {
        dragMoved = true;
        camX = e.clientX - panStartX;
        camY = e.clientY - panStartY;
        return;
      }
      const hit = hitTest(pos.x, pos.y);
      hoveredId = hit ? hit.id : null;
      canvas.style.cursor = hit ? "pointer" : "grab";
    }

    function onMouseUp(e) {
      if (draggingNode && !dragMoved) {
        selectDot(draggingNode.id, false);
      } else if (isPanning && !dragMoved && e.target === canvas) {
        selectDot(null, false);
      }
      draggingNode = null;
      isPanning = false;
    }

    function onWheel(e) {
      e.preventDefault();
      targetCamX = null;
      targetCamY = null;
      targetZoom = null;
      const pos = getCanvasCoords(e);
      const before = screenToWorld(pos.x, pos.y);
      const factor = e.deltaY > 0 ? 0.9 : 1.11;
      zoom = Math.max(0.28, Math.min(2.8, zoom * factor));
      // Cursor-anchored smooth zoom!
      camX = pos.x - width / 2 - before.x * zoom;
      camY = pos.y - height / 2 - before.y * zoom;
    }

    return { init, resize, setData, start, fitToView, focusNode };
  })();

  async function loadGraph(shouldFit = false) {
    const data = await api("/api/graph");
    state.graphData = data;
    $("#dotsCountBadge").textContent = String((data.nodes || []).length);
    if (data.graph_sync) {
      renderGraphSyncPill(data.graph_sync);
    }
    graphEngine.setData(data.nodes || [], data.links || []);
    if (shouldFit) {
      graphEngine.fitToView();
    }
    renderGraphTagBar(data.tags || []);
    renderGraphInspector();
  }

  function renderGraphTagBar(tags) {
    const bar = $("#graphTagBar");
    const pills = [
      `<button class="pill ${state.activeTagFilter === "" ? "active" : ""}" data-tag="">Tüm Kavramlar (${state.graphData.nodes.length})</button>`,
      ...tags.slice(0, 12).map(
        (t) =>
          `<button class="pill ${state.activeTagFilter === t.tag ? "active" : ""}" data-tag="${esc(t.tag)}">#${esc(t.tag)} (${t.count})</button>`
      ),
    ];
    bar.innerHTML = pills.join("");
    bar.querySelectorAll(".pill").forEach((p) => {
      p.addEventListener("click", () => {
        state.activeTagFilter = p.dataset.tag;
        renderGraphTagBar(tags);
        renderGraphInspector();
      });
    });
  }

  function selectDot(dotId, panCamera = true) {
    state.selectedDotId = dotId;
    if (dotId && panCamera) {
      graphEngine.focusNode(dotId);
    }
    renderGraphInspector();
  }

  function renderGraphInspector() {
    const panel = $("#graphInspector");
    const nodes = state.graphData.nodes || [];
    const links = state.graphData.links || [];

    if (!state.selectedDotId) {
      const visible = nodes
        .filter((n) => {
          if (state.activeTagFilter && !(n.tags || []).includes(state.activeTagFilter)) return false;
          if (state.graphSearch) {
            const q = state.graphSearch.toLowerCase();
            const logsHay = (n.logs || []).map((lg) => `${lg.title} ${lg.source}`).join(" ");
            return `${n.title} ${n.recall_note || ""} ${n.summary || ""} ${logsHay} ${(n.tags || []).join(" ")}`.toLowerCase().includes(q);
          }
          return true;
        })
        .sort((a, b) => (b.total_seconds || 0) - (a.total_seconds || 0));

      const totalSecAll = visible.reduce((acc, n) => acc + (n.total_seconds || 0), 0);

      panel.innerHTML = `
        <div class="card-header" style="margin-bottom:4px;">
          <div>
            <h2>Second Brain (${visible.length} Kavram)</h2>
            <p class="muted small">
              ${totalSecAll > 0 ? `Toplam ${fmtDuration(totalSecAll)} bilgi tüketimi · ` : ""}Tükettikçe otomatik büyür. Detay ve tüketim logları için bir Dot seç.
            </p>
          </div>
        </div>
        ${
          visible.length === 0
            ? `<div class="muted small" style="padding:14px 0;line-height:1.6;">
                 İkinci Beyin arka planda son 14 günün bilgi içerikli tüketimlerini otomatik tarayıp haritalıyor.
                 Birkaç saniye içinde kavram düğümleri burada belirecek.
               </div>`
            : visible
                .map((d) => {
                  const previewRaw = (d.summary || d.recall_note || "")
                    .replace(/^#{1,4}\s+.*$/gm, "")
                    .replace(/^[-*•]\s*/gm, "")
                    .replace(/\*\*/g, "")
                    .replace(/\s+/g, " ")
                    .trim();
                  const preview = previewRaw.length > 105 ? previewRaw.slice(0, 103) + "…" : previewRaw;
                  const durLabel = d.total_seconds > 0 ? fmtDuration(d.total_seconds) : "";
                  const daysBadge = d.days_count > 1 ? `${d.days_count} gün` : formatDayTr(d.last_day || d.day);
                  return `
              <div class="dot-list-item" data-id="${d.id}">
                <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
                  <strong style="font-size:13.5px;color:#fff;line-height:1.35;">${esc(d.title)}</strong>
                  ${durLabel ? `<span class="dot-dur-chip">${esc(durLabel)}</span>` : ""}
                </div>
                ${preview ? `<div class="muted small" style="margin-top:5px;line-height:1.45;">${esc(preview)}</div>` : ""}
                <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:7px;align-items:center;">
                  <span class="type-badge ${esc(d.source_type)}">${esc(TYPE_LABELS[d.source_type] || "Kavram")}</span>
                  <span class="muted" style="font-size:11px;">${esc(daysBadge)}</span>
                  ${(d.tags || []).slice(0, 3).map((t) => `<span class="tag-chip">#${esc(t)}</span>`).join("")}
                </div>
              </div>`;
                })
                .join("")
        }`;

      panel.querySelectorAll(".dot-list-item").forEach((el) => {
        el.addEventListener("click", () => selectDot(Number(el.dataset.id), true));
      });
      return;
    }

    const dot = nodes.find((n) => n.id === state.selectedDotId);
    if (!dot) {
      state.selectedDotId = null;
      renderGraphInspector();
      return;
    }

    // Find connected dots
    const connected = [];
    const connectedIds = new Set([dot.id]);
    links.forEach((l) => {
      if (l.source === dot.id || l.target === dot.id) {
        const otherId = l.source === dot.id ? l.target : l.source;
        connectedIds.add(otherId);
        const other = nodes.find((n) => n.id === otherId);
        if (other) connected.push({ dot: other, reason: l.reason, type: l.type });
      }
    });

    const linkableOptions = nodes
      .filter((n) => !connectedIds.has(n.id))
      .map((n) => `<option value="${n.id}">${esc(n.title)}</option>`)
      .join("");

    const linkBadge = (type) => {
      if (type === "ai") return `<span class="mini-pill ai-link">✨ AI Bağı</span>`;
      if (type === "manual") return `<span class="mini-pill">Manuel</span>`;
      return `<span class="mini-pill">Ortak Etiket</span>`;
    };

    const dayBreakdown = dot.day_breakdown || [];
    const logsHtml =
      dayBreakdown.length > 0
        ? dayBreakdown
            .map(
              (grp) => `
            <div class="dot-day-group">
              <div class="dot-day-group-head">
                <div>
                  <span class="dot-day-label">📅 ${esc(formatDayTr(grp.day))}</span>
                  <span class="dot-day-dur">${fmtDuration(grp.total_seconds)}</span>
                </div>
                <button
                  class="btn btn-sm btn-ghost dot-jump-day-btn"
                  data-day="${esc(grp.day)}"
                  data-start="${esc(grp.logs?.[0]?.start_hhmm || "")}"
                  data-title="${esc(grp.logs?.[0]?.title || "")}"
                  title="Bu günün zaman çizelgesi ve loguna git"
                >
                  Zaman Çizelgesine Git ↗
                </button>
              </div>
              <div class="dot-day-logs">
                ${(grp.logs || [])
                  .map(
                    (lg) => `
                  <div class="dot-log-row">
                    ${
                      lg.thumbnail_url
                        ? `<img class="dot-log-thumb" src="${esc(lg.thumbnail_url)}" alt="" loading="lazy" />`
                        : ""
                    }
                    <div class="dot-log-main">
                      <div class="dot-log-title" title="${esc(lg.title)}">
                        ${
                          lg.url
                            ? `<a href="${esc(lg.url)}" target="_blank" rel="noopener">${esc(lg.title)} ↗</a>`
                            : esc(lg.title)
                        }
                      </div>
                      <div class="dot-log-meta">
                        <span class="dot-log-time">${esc(lg.start_hhmm)}${lg.end_hhmm ? `–${esc(lg.end_hhmm)}` : ""}</span>
                        <span>${fmtDuration(lg.duration_seconds)}</span>
                        ${lg.source ? `<span>· ${esc(lg.source)}</span>` : ""}
                      </div>
                    </div>
                    <button
                      class="btn btn-sm btn-ghost dot-jump-log-btn"
                      data-day="${esc(lg.day)}"
                      data-start="${esc(lg.start_hhmm || "")}"
                      data-title="${esc(lg.title)}"
                      title="Bu tüketimin zaman çizelgesi loguna git"
                    >
                      Loga Git →
                    </button>
                  </div>`
                  )
                  .join("")}
              </div>
            </div>`
            )
            .join("")
        : `
          <div class="dot-day-group">
            <div class="dot-day-group-head">
              <div>
                <span class="dot-day-label">📅 ${esc(formatDayTr(dot.day))}</span>
                ${dot.total_seconds ? `<span class="dot-day-dur">${fmtDuration(dot.total_seconds)}</span>` : ""}
              </div>
              <button class="btn btn-sm btn-ghost dot-jump-day-btn" data-day="${esc(dot.day)}" data-start="" data-title="${esc(dot.title)}">
                O Güne Git ↗
              </button>
            </div>
          </div>`;

    panel.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <button class="btn btn-sm btn-ghost" id="backToDotListBtn">← Tüm Kavramlar</button>
        <span class="type-badge ${esc(dot.source_type)}">${esc(TYPE_LABELS[dot.source_type] || "Kavram")}</span>
      </div>

      <div>
        <h2 style="font-size:18px;line-height:1.3;color:#fff;letter-spacing:-0.02em;">${esc(dot.title)}</h2>
        <div class="dot-stat-strip">
          ${dot.total_seconds > 0 ? `<span class="dot-stat-pill primary">⏱ ${fmtDuration(dot.total_seconds)}</span>` : ""}
          <span class="dot-stat-pill">📅 ${dot.days_count || 1} gün</span>
          ${dot.log_count > 0 ? `<span class="dot-stat-pill">🧾 ${dot.log_count} kayıt</span>` : ""}
        </div>
        ${
          (dot.tags || []).length
            ? `<div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:8px;">${dot.tags
                .map((t) => `<span class="tag-chip">#${esc(t)}</span>`)
                .join("")}</div>`
            : ""
        }
      </div>

      ${
        dot.summary
          ? `<div class="dot-knowledge-card">
               <div class="dot-section-label">📚 Bilgi Notu</div>
               <div class="dot-knowledge-body">${renderNarrativeMarkdown(dot.summary)}</div>
             </div>`
          : ""
      }

      ${
        dot.recall_note
          ? `<div class="recall-callout"><strong>Kişisel Notum:</strong><br/>${esc(dot.recall_note)}</div>`
          : ""
      }

      <div>
        <div class="card-label" style="margin-bottom:8px;">🕒 Tüketim Geçmişi &amp; Loglar</div>
        <div class="dot-logs-stack">${logsHtml}</div>
      </div>

      <div>
        <div class="card-label" style="margin-bottom:8px;">🔗 Bağlantılı Dot'lar (${connected.length})</div>
        <div class="mini-list">
          ${
            connected.length === 0
              ? `<div class="muted small">Henüz bağlantılı Dot yok. Yeni içerikler tükettikçe AI anlamsal bağlar kuracak.</div>`
              : connected
                  .map(
                    (c) => `
                <div class="mini-row dot-link-row" style="cursor:pointer;" data-jump="${c.dot.id}">
                  <div style="min-width:0;">
                    <div class="mini-row-title">● ${esc(c.dot.title)}</div>
                    ${c.reason ? `<div class="muted" style="font-size:11.5px;margin-top:2px;">${esc(c.reason)}</div>` : ""}
                  </div>
                  ${linkBadge(c.type)}
                </div>`
                  )
                  .join("")
          }
        </div>
      </div>

      ${
        linkableOptions
          ? `
        <div style="display:flex;gap:6px;margin-top:2px;">
          <select id="linkTargetSelect" class="input" style="flex:1;">
            <option value="">Başka bir Dot ile bağla...</option>
            ${linkableOptions}
          </select>
          <button class="btn btn-sm btn-primary-outline" id="addManualLinkBtn">Bağla</button>
        </div>`
          : ""
      }

      <details class="quiet-details dot-edit-details">
        <summary class="quiet-summary" style="padding:10px 12px;font-size:13px;">
          <span>✎ Notu Düzenle veya Kişisel Not Ekle</span>
        </summary>
        <div class="quiet-body" style="padding:12px;">
          <div class="form-group">
            <label>Bilgi Notu (Markdown destekli)</label>
            <textarea id="editDotSummary" class="textarea" rows="5">${esc(dot.summary || "")}</textarea>
          </div>
          <div class="form-group">
            <label>Kişisel Notum</label>
            <textarea id="editDotRecall" class="textarea" rows="2">${esc(dot.recall_note || "")}</textarea>
          </div>
          <div class="form-group">
            <label>Etiketler (virgülle)</label>
            <input id="editDotTags" class="input" value="${esc((dot.tags || []).join(", "))}" />
          </div>
          <div class="btn-group">
            <button class="btn btn-sm btn-primary" id="saveDotEditsBtn">Kaydet</button>
            <button class="btn btn-sm btn-danger-outline" id="deleteDotBtn">Dot'u Sil</button>
          </div>
        </div>
      </details>
    `;

    $("#backToDotListBtn").addEventListener("click", () => selectDot(null, false));

    panel.querySelectorAll("[data-jump]").forEach((el) => {
      el.addEventListener("click", () => selectDot(Number(el.dataset.jump), true));
    });

    panel.querySelectorAll(".dot-jump-day-btn, .dot-jump-log-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        jumpToConsumptionLog(btn.dataset.day, btn.dataset.start, btn.dataset.title);
      });
    });

    $("#saveDotEditsBtn").addEventListener("click", async () => {
      try {
        await api(`/api/dots/${dot.id}`, {
          method: "PUT",
          body: JSON.stringify({
            recall_note: $("#editDotRecall").value,
            summary: $("#editDotSummary").value,
            tags: $("#editDotTags").value,
          }),
        });
        showToast("Dot güncellendi");
        await loadGraph(false);
      } catch (err) {
        showToast(err.message);
      }
    });

    $("#deleteDotBtn").addEventListener("click", async () => {
      if (!confirm("Bu Dot'u silmek istediğine emin misin?")) return;
      try {
        await api(`/api/dots/${dot.id}`, { method: "DELETE" });
        state.selectedDotId = null;
        showToast("Dot silindi");
        await Promise.all([loadGraph(false), pollStatus()]);
      } catch (err) {
        showToast(err.message);
      }
    });

    const linkBtn = $("#addManualLinkBtn");
    if (linkBtn) {
      linkBtn.addEventListener("click", async () => {
        const targetId = Number($("#linkTargetSelect").value);
        if (!targetId) return;
        try {
          await api("/api/links", {
            method: "POST",
            body: JSON.stringify({ source_id: dot.id, target_id: targetId }),
          });
          showToast("Dot bağlantısı kuruldu");
          await loadGraph(false);
        } catch (err) {
          showToast(err.message);
        }
      });
    }
  }

  // ---------- Quick Dot Modal ----------
  function openDotModal(prefill = {}) {
    $("#mTitle").value = prefill.title || "";
    $("#mRecallNote").value = prefill.recall_note || "";
    $("#mSummary").value = prefill.summary || "";
    $("#mTags").value = prefill.tags || "";
    $("#mSourceType").value = prefill.source_type || "note";
    $("#mSourceUrl").value = prefill.source_url || "";
    $("#mCandidateKey").value = prefill.candidate_key || "";
    $("#mDurationSec").value = String(prefill.duration_seconds || 0);
    $("#dotModal").classList.remove("hidden");
    setTimeout(() => $("#mTitle").focus(), 40);
  }

  function closeDotModal() {
    $("#dotModal").classList.add("hidden");
  }

  // ---------- Settings ----------
  async function loadSettings() {
    const s = await api("/api/settings");
    state.settings = s;
    $("#setUserName").value = s.user_name || "";
    $("#setPollInterval").value = s.poll_interval_sec ?? 5;
    $("#setIdleThreshold").value = s.idle_threshold_sec ?? 120;
    $("#setPrivacyApps").value = (s.privacy_apps || []).join(", ");
    $("#setPrivacyDomains").value = (s.privacy_domains || []).join(", ");
    $("#setFocusKws").value = (s.custom_focus_keywords || []).join(", ");
    $("#setDriftKws").value = (s.custom_drift_keywords || []).join(", ");
    $("#setAiProvider").value = s.ai_provider || "none";
    $("#setAiModel").value = s.ai_model || "";
    $("#setAiKey").value = "";
    $("#aiKeyStatus").textContent = s.ai_api_key_set ? `(Kayıtlı: ${s.ai_api_key_masked})` : "(Henüz girilmedi)";
    await loadImportStatus();
  }

  async function loadImportStatus() {
    try {
      const st = await api("/api/import/status");
      const ch = st.chrome || {};
      const kc = st.knowledgec || {};
      $("#chromeImportStatus").textContent = ch.permission_denied
        ? "Tam Disk Erişimi gerekiyor: Sistem Ayarları → Gizlilik ve Güvenlik → Tam Disk Erişimi → Terminal'i açıp Terminal'i yeniden başlat."
        : ch.available
        ? `${ch.profiles_count} Chrome profili bulundu (${(ch.profiles || []).join(", ")}). Şu ana kadar ${ch.imported_days || 0} gün içe aktarıldı.`
        : "Bu Mac'te Chrome History dosyası bulunamadı.";
      $("#macosImportStatus").textContent = !kc.exists
        ? "knowledgeC.db bulunamadı (Screen Time kapalı olabilir)."
        : kc.readable
        ? `Okunabilir durumda! Şu ana kadar ${kc.imported_days || 0} gün içe aktarıldı.`
        : "Tam Disk Erişimi gerekiyor: Sistem Ayarları → Gizlilik ve Güvenlik → Tam Disk Erişimi → Terminal'i açıp Lucid'i yeniden başlat.";
      const ft = st.callhistory || {};
      const ftEl = $("#facetimeImportStatus");
      if (ftEl) {
        ftEl.textContent = !ft.exists
          ? "CallHistory.storedata bulunamadı."
          : ft.readable
          ? `Doğrudan FaceTime veritabanı okunabilir! Şu ana kadar ${ft.imported_days || 0} gün içe aktarıldı.`
          : "Tam Disk Erişimi gerekiyor (Terminal izni açıldığında otomatik okunur).";
      }
    } catch {
      // ignore
    }
  }

  function splitCsv(str) {
    return String(str || "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  }

  // ---------- Wire Events ----------
  function bindEvents() {
    $$(".nav-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.view));
    });
    $("#brandHome").addEventListener("click", () => switchView("timeline"));

    // Day switcher
    $("#daySelect").addEventListener("change", (e) => loadDay(e.target.value));
    $("#prevDayBtn").addEventListener("click", () => {
      const idx = state.availableDays.indexOf(state.selectedDay);
      if (idx >= 0 && idx < state.availableDays.length - 1) {
        loadDay(state.availableDays[idx + 1]);
      }
    });
    $("#nextDayBtn").addEventListener("click", () => {
      const idx = state.availableDays.indexOf(state.selectedDay);
      if (idx > 0) {
        loadDay(state.availableDays[idx - 1]);
      }
    });

    // Collector pause/resume
    $("#collectorPill").addEventListener("click", async () => {
      try {
        const res = await api("/api/collector/toggle", { method: "POST" });
        showToast(res.paused ? "Takipçi duraklatıldı" : "Takipçi devam ediyor");
        await pollStatus();
      } catch (err) {
        showToast(err.message);
      }
    });

    // Schedule Layout Switch (Google Calendar 7-Day View vs Horizontal Premiere View)
    $$("#scheduleLayoutSwitch .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => setScheduleLayout(btn.dataset.layout));
    });
    $("#prevWeekBtn").addEventListener("click", () => {
      if (state.weekData?.prev_week_anchor) loadWeek(state.weekData.prev_week_anchor);
    });
    $("#nextWeekBtn").addEventListener("click", () => {
      if (state.weekData?.next_week_anchor) loadWeek(state.weekData.next_week_anchor);
    });

    // Premiere Timeline mode & zoom controls
    $$("#timelineModeSwitch .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => setTimelineMode(btn.dataset.mode));
    });
    $$(".zoom-btn").forEach((btn) => {
      btn.addEventListener("click", () => setTimelineZoom(Number(btn.dataset.zoom)));
    });
    $("#zoomSlider").addEventListener("input", (e) => setTimelineZoom(Number(e.target.value)));
    $("#closeDrilldownBtn").addEventListener("click", () => {
      state.selectedDrilldown = null;
      state.highlightedTrackId = null;
      $("#drilldownPanel").classList.add("hidden");
      if (state.dayData?.timeline) renderPremiereTimeline(state.dayData.timeline);
    });

    $("#renameTopicBtn").addEventListener("click", async () => {
      const dd = state.selectedDrilldown;
      if (!dd || !dd.topicBlockKey) return;
      const nextTitle = prompt("Bu konu bloğuna yeni ad ver:", dd.title);
      if (!nextTitle || !nextTitle.trim()) return;
      try {
        await api("/api/topic-override", {
          method: "POST",
          body: JSON.stringify({
            day: state.selectedDay,
            block_key: dd.topicBlockKey,
            title: nextTitle.trim(),
          }),
        });
        $("#drilldownTitle").textContent = nextTitle.trim();
        dd.title = nextTitle.trim();
        showToast("Konu bloğu yeniden adlandırıldı");
        await loadDay(state.selectedDay);
      } catch (err) {
        showToast(err.message);
      }
    });

    const runAiStoryBuilder = async () => {
      const btn1 = $("#aiNameTopicsBtn");
      const btn2 = $("#heroAiStoryBtn");
      const errBox = $("#timelineAiStatusBox");
      const errText = $("#timelineAiStatusText");
      errBox.classList.add("hidden");
      if (btn1) { btn1.disabled = true; btn1.textContent = "Analiz ediliyor..."; }
      if (btn2) { btn2.disabled = true; btn2.textContent = "✨ Özetleniyor..."; }
      try {
        const res = await api("/api/ai/name-topics", {
          method: "POST",
          body: JSON.stringify({ day: state.selectedDay }),
        });
        showToast(`Günün özeti ve ${res.updated} büyük konu bloğu hazır! (${res.model || "AI"})`);
        await loadDay(state.selectedDay);
      } catch (err) {
        errText.textContent = `⚠ ${err.message}`;
        errBox.classList.remove("hidden");
        showToast(err.message);
      } finally {
        if (btn1) { btn1.disabled = false; btn1.textContent = "✨ AI ile Büyük Resmi Çıkar"; }
        if (btn2) { btn2.disabled = false; btn2.textContent = state.dayData?.day_story?.is_ai ? "✓ AI Özeti · Yenile" : "✨ AI ile Günü Özetle"; }
      }
    };
    $("#aiNameTopicsBtn").addEventListener("click", runAiStoryBuilder);
    $("#heroAiStoryBtn").addEventListener("click", runAiStoryBuilder);

    $("#testAiBtn").addEventListener("click", async () => {
      const btn = $("#testAiBtn");
      const box = $("#aiTestResultBox");
      const text = $("#aiTestResultText");
      btn.disabled = true;
      btn.textContent = "Test ediliyor...";
      try {
        // Save current settings first if user just pasted a new key!
        await api("/api/settings", {
          method: "PUT",
          body: JSON.stringify({
            ai_provider: $("#setAiProvider").value,
            ai_model: $("#setAiModel").value.trim(),
            ai_api_key: $("#setAiKey").value.trim(),
          }),
        });
        const res = await api("/api/ai/test", { method: "POST" });
        text.textContent = `✓ ${res.message}`;
        box.classList.remove("hidden");
        await loadSettings();
      } catch (err) {
        text.textContent = `⚠ ${err.message}`;
        box.classList.remove("hidden");
      } finally {
        btn.disabled = false;
        btn.textContent = "Bağlantıyı Test Et";
      }
    });

    // Save Intention
    const saveIntention = async () => {
      await api("/api/reflection", {
        method: "POST",
        body: JSON.stringify({ day: state.selectedDay, intention: $("#intentionInput").value }),
      });
      showToast("Günün niyeti kaydedildi");
    };
    $("#saveIntentionBtn").addEventListener("click", saveIntention);
    $("#intentionInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") saveIntention();
    });

    // Run AI Deep Analysis
    $("#runAiBtn")?.addEventListener("click", async () => {
      const btn = $("#runAiBtn");
      btn.disabled = true;
      btn.textContent = "Analiz ediliyor...";
      try {
        const res = await api("/api/ai/analyze", {
          method: "POST",
          body: JSON.stringify({ day: state.selectedDay }),
        });
        $("#aiAnalysisText").textContent = res.analysis;
        $("#aiAnalysisBox").classList.remove("hidden");
        showToast("AI gün sonu analizi hazır");
      } catch (err) {
        showToast(err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = "✨ AI Derin Analiz";
      }
    });

    // Dot Modal (still usable from Timeline clip "+ Dot" if desired)
    $("#closeDotModalBtn")?.addEventListener("click", closeDotModal);
    $("#cancelDotModalBtn")?.addEventListener("click", closeDotModal);
    $("#dotModalBackdrop")?.addEventListener("click", closeDotModal);

    $("#dotModalForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await api("/api/dots", {
          method: "POST",
          body: JSON.stringify({
            title: $("#mTitle").value,
            recall_note: $("#mRecallNote").value,
            summary: $("#mSummary").value,
            tags: $("#mTags").value,
            source_type: $("#mSourceType").value,
            source_url: $("#mSourceUrl").value,
            candidate_key: $("#mCandidateKey").value,
            duration_seconds: Number($("#mDurationSec").value || 0),
            day: state.selectedDay,
          }),
        });
        closeDotModal();
        showToast("Yeni Dot eklendi!");
        await Promise.all([loadDay(state.selectedDay), pollStatus()]);
        if (state.currentView === "graph") await loadGraph(false);
      } catch (err) {
        showToast(err.message);
      }
    });

    // Graph search, fit-to-view & quiet automatic background sync trigger
    $("#graphSearchInput")?.addEventListener("input", (e) => {
      state.graphSearch = e.target.value.trim();
      renderGraphInspector();
    });
    $("#resetGraphBtn")?.addEventListener("click", () => graphEngine.fitToView());
    $("#graphAutoSyncPill")?.addEventListener("click", async () => {
      try {
        await api("/api/graph/sync", { method: "POST", body: JSON.stringify({ force: false }) });
        showToast("Arka plan Second Brain senkronu kontrol ediliyor...");
        await pollStatus();
      } catch (err) {
        showToast(err.message);
      }
    });

    // Odak & Plan — Focus Bottle target, intention/reward & daily tasks
    const saveBottleTarget = async (mins) => {
      const m = Math.max(30, Math.min(720, Number(mins || 240)));
      try {
        await api("/api/plan", {
          method: "PUT",
          body: JSON.stringify({ day: state.selectedDay, target_minutes: m }),
        });
        await loadPlan(state.selectedDay);
        showToast(`Günlük odak hedefin ${fmtHoursMin(m)} olarak güncellendi`);
      } catch (err) {
        showToast(err.message);
      }
    };

    $$("#goalPresetPills .pill").forEach((pill) => {
      pill.addEventListener("click", () => saveBottleTarget(Number(pill.dataset.mins)));
    });

    $("#planTargetSlider")?.addEventListener("input", (e) => {
      const m = Number(e.target.value || 240);
      if ($("#planTargetLabel")) $("#planTargetLabel").textContent = fmtHoursMin(m);
      $$("#goalPresetPills .pill").forEach((p) => p.classList.toggle("active", Number(p.dataset.mins) === m));
    });
    $("#planTargetSlider")?.addEventListener("change", (e) => saveBottleTarget(Number(e.target.value || 240)));

    const savePlanMeta = async () => {
      try {
        const intention = $("#planIntentionInput")?.value || "";
        const reward_note = $("#planRewardInput")?.value || "";
        await api("/api/plan", {
          method: "PUT",
          body: JSON.stringify({ day: state.selectedDay, intention, reward_note }),
        });
        if ($("#intentionInput")) $("#intentionInput").value = intention;
        await loadPlan(state.selectedDay);
        showToast("Günün odak planı kaydedildi ✓");
      } catch (err) {
        showToast(err.message);
      }
    };
    $("#savePlanMetaBtn")?.addEventListener("click", savePlanMeta);
    $("#planIntentionInput")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") savePlanMeta();
    });
    $("#planRewardInput")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") savePlanMeta();
    });

    $("#addTaskForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const titleInput = $("#newTaskTitle");
      const title = (titleInput?.value || "").trim();
      if (!title) return;
      try {
        await api("/api/tasks", {
          method: "POST",
          body: JSON.stringify({
            day: state.selectedDay,
            title,
            category: $("#newTaskCategory")?.value || "study",
            target_minutes: Number($("#newTaskMinutes")?.value || 0),
          }),
        });
        titleInput.value = "";
        await loadPlan(state.selectedDay);
      } catch (err) {
        showToast(err.message);
      }
    });

    $("#carryOverTasksBtn")?.addEventListener("click", async () => {
      try {
        const res = await api("/api/tasks/carry-over", {
          method: "POST",
          body: JSON.stringify({ day: state.selectedDay }),
        });
        showToast(`${res.copied || 0} görev bugüne taşındı`);
        await loadPlan(state.selectedDay);
      } catch (err) {
        showToast(err.message);
      }
    });

    // Settings save
    $("#saveSettingsBtn").addEventListener("click", async () => {
      try {
        await api("/api/settings", {
          method: "PUT",
          body: JSON.stringify({
            user_name: $("#setUserName").value.trim(),
            poll_interval_sec: Number($("#setPollInterval").value || 5),
            idle_threshold_sec: Number($("#setIdleThreshold").value || 120),
            privacy_apps: splitCsv($("#setPrivacyApps").value),
            privacy_domains: splitCsv($("#setPrivacyDomains").value),
            custom_focus_keywords: splitCsv($("#setFocusKws").value),
            custom_drift_keywords: splitCsv($("#setDriftKws").value),
            ai_provider: $("#setAiProvider").value,
            ai_model: $("#setAiModel").value.trim(),
            ai_api_key: $("#setAiKey").value.trim(),
          }),
        });
        showToast("Ayarlar kaydedildi");
        await Promise.all([loadSettings(), loadDay(state.selectedDay)]);
      } catch (err) {
        showToast(err.message);
      }
    });

    // Demo seed & clear
    const clearDemo = async () => {
      await api("/api/demo/clear", { method: "POST" });
      state.selectedDotId = null;
      showToast("Demo verileri temizlendi — tamamen canlı veridesin");
      await Promise.all([pollStatus(), loadDay(state.selectedDay)]);
      if (state.currentView === "graph") await loadGraph();
    };
    $("#clearDemoQuickBtn").addEventListener("click", clearDemo);
    $("#clearDemoBtn").addEventListener("click", clearDemo);
    $("#jumpToImportBtn").addEventListener("click", () => switchView("settings"));
    $("#topSyncHistoryBtn").addEventListener("click", () => switchView("settings"));

    const runImport = async (endpoint, btnEl, defaultLabel) => {
      const days = Number($("#importDaysSelect").value || 14);
      btnEl.disabled = true;
      btnEl.textContent = "İçe aktarılıyor...";
      try {
        const res = await api(endpoint, {
          method: "POST",
          body: JSON.stringify({ days }),
        });
        const msg = `✓ ${res.days_count} gün boyunca ${res.events_imported} aktivite kaydı içe aktarıldı.` +
          (res.skipped_private ? ` (${res.skipped_private} gizli domain atlandı.)` : "") +
          ` Üstteki tarih seçiciden geçmiş günlerini hemen inceleyebilirsin!`;
        $("#importResultText").textContent = msg;
        $("#importResultBox").classList.remove("hidden");
        showToast(`${res.days_count} gün içe aktarıldı!`);
        await Promise.all([pollStatus(), loadImportStatus()]);
        if (res.days && res.days.length > 0) {
          await loadDay(res.days[0]);
        }
      } catch (err) {
        $("#importResultText").textContent = `⚠ ${err.message}`;
        $("#importResultBox").classList.remove("hidden");
        showToast(err.message);
      } finally {
        btnEl.disabled = false;
        btnEl.textContent = defaultLabel;
      }
    };

    $("#importChromeBtn").addEventListener("click", (e) =>
      runImport("/api/import/chrome", e.currentTarget, "Chrome Geçmişini İçe Aktar")
    );
    $("#importMacosBtn").addEventListener("click", (e) =>
      runImport("/api/import/macos", e.currentTarget, "macOS Geçmişini İçe Aktar")
    );
    $("#importFacetimeBtn").addEventListener("click", (e) =>
      runImport("/api/import/facetime", e.currentTarget, "FaceTime Geçmişini İçe Aktar")
    );

    $("#importYtTakeoutBtn").addEventListener("click", () => {
      $("#ytTakeoutFileInput").click();
    });
    $("#ytTakeoutFileInput").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const btn = $("#importYtTakeoutBtn");
      const days = Number($("#importDaysSelect").value || 30);
      btn.disabled = true;
      btn.textContent = "Yükleniyor...";
      try {
        const text = await file.text();
        const res = await api("/api/import/youtube-takeout", {
          method: "POST",
          body: JSON.stringify({ days, content: text }),
        });
        const msg = `✓ YouTube Takeout: ${res.days_count} gün boyunca ${res.events_imported} video içe aktarıldı` +
          (res.skipped_dupes ? ` (${res.skipped_dupes} video zaten Chrome geçmişinde olduğu için çift sayılmadı).` : ".");
        $("#importResultText").textContent = msg;
        $("#importResultBox").classList.remove("hidden");
        showToast(`${res.events_imported} YouTube videosu içe aktarıldı!`);
        await Promise.all([pollStatus(), loadImportStatus()]);
        if (res.days && res.days.length > 0) {
          await loadDay(res.days[0]);
        }
      } catch (err) {
        $("#importResultText").textContent = `⚠ ${err.message}`;
        $("#importResultBox").classList.remove("hidden");
        showToast(err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = "watch-history.json Yükle";
        e.target.value = "";
      }
    });

    $("#seedDemoBtn").addEventListener("click", async () => {
      await api("/api/demo/seed", {
        method: "POST",
        body: JSON.stringify({ day: state.selectedDay }),
      });
      showToast("Örnek gün verisi yüklendi");
      await Promise.all([pollStatus(), loadDay(state.selectedDay)]);
      if (state.currentView === "graph") await loadGraph();
    });
  }

  // ---------- Boot ----------
  async function boot() {
    graphEngine.init();
    bindEvents();
    await pollStatus();
    await loadDay(state.selectedDay);
    setInterval(pollStatus, 5000);
    // Refresh active day gently ONLY when idle at 1x zoom with no drilldown open
    setInterval(() => {
      if (
        state.currentView === "timeline" &&
        document.visibilityState === "visible" &&
        state.timelineZoom <= 1.05 &&
        !state.selectedDrilldown
      ) {
        loadDay(state.selectedDay);
      }
    }, 60000);
  }

  boot();
})();
