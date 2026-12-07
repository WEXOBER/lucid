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
    graphDayFilter: "all", // all | today | 3d | 7d | 14d | day:YYYY-MM-DD
    graphAvailableDays: [],
    activeClusterFilter: "",
    selectedDotId: null,
    activeTagFilter: "",
    graphSearch: "",
    trendsData: null,
    chatHistory: [],
    chatClusterId: "",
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

      // Keep Focus Bottle & Liquid Task Bars live-flowing while on the Odak & Plan view
      if (state.currentView === "plan" && state.selectedDay) {
        loadPlan(state.selectedDay).catch(() => {});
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
    loadWeeklyTrends(state.selectedDay).catch(() => {});
    if (refreshWeek && state.scheduleLayout === "calendar") {
      await loadWeek(state.selectedDay);
    }
  }

  // ---------- #7: Weekly Trends & Deep Insights ----------
  async function loadWeeklyTrends(anchorDay) {
    const d = anchorDay || state.selectedDay;
    if (!d) return;
    const data = await api(`/api/insights/trends?date=${encodeURIComponent(d)}`);
    state.trendsData = data;
    renderWeeklyTrends(data);
  }

  function renderWeeklyTrends(t) {
    if (!t || !t.this_week) return;
    const tw = t.this_week;
    const delta = t.focus_delta_pct;
    const deltaText =
      delta === null || delta === undefined
        ? "Önceki hafta verisi yok"
        : delta > 0
        ? `▲ +%${delta} geçen haftaya göre`
        : delta < 0
        ? `▼ -%${Math.abs(delta)} geçen haftaya göre`
        : "• Geçen haftayla aynı";
    const deltaClass = delta > 0 ? "pos" : delta < 0 ? "neg" : "";

    const topD = (t.top_distractors || [])[0];
    const grid = $("#wtMetricsGrid");
    if (grid) {
      grid.innerHTML = `
        <div class="wt-metric">
          <div class="wt-metric-lbl">Son 7 Gün Odak</div>
          <div class="wt-metric-val">${fmtDuration(tw.focus_seconds)}</div>
          <div class="wt-metric-sub ${deltaClass}">${esc(deltaText)}</div>
        </div>
        <div class="wt-metric">
          <div class="wt-metric-lbl">En Verimli Saat Aralığın</div>
          <div class="wt-metric-val" style="color:#7dd3fc;">${esc(t.peak_window || "—")}</div>
          <div class="wt-metric-sub">${t.peak_window_seconds ? `${fmtDuration(t.peak_window_seconds)} derin odak` : "Veri birikiyor"}</div>
        </div>
        <div class="wt-metric">
          <div class="wt-metric-lbl">Odak / Sapma Oranı</div>
          <div class="wt-metric-val" style="color:${tw.focus_ratio_pct >= 65 ? "#63e686" : "#ffd60a"};">%${tw.focus_ratio_pct}</div>
          <div class="wt-metric-sub">Sapma: ${fmtDuration(tw.drift_seconds)}</div>
        </div>
        <div class="wt-metric">
          <div class="wt-metric-lbl">En Büyük Dikkat Hırsızı</div>
          <div class="wt-metric-val" style="color:#ff9c96;font-size:16px;">${topD ? esc(topD.name) : "Yok 🎉"}</div>
          <div class="wt-metric-sub">${topD ? `${fmtDuration(topD.seconds)} · sapmaların %${topD.pct}'i` : "Harika disiplin!"}</div>
        </div>`;
    }

    // 7-day sparkline bars (Focus emerald/blue vs Drift coral)
    const spark = $("#wtSparkBars");
    if (spark) {
      const days = tw.daily || [];
      const maxSec = Math.max(1800, ...days.map((d) => (d.focus_seconds || 0) + (d.drift_seconds || 0)));
      spark.innerHTML = days
        .map((d) => {
          const fH = Math.round(((d.focus_seconds || 0) / maxSec) * 92);
          const drH = Math.round(((d.drift_seconds || 0) / maxSec) * 92);
          return `
            <button type="button" class="wt-spark-col ${d.day === state.selectedDay ? "active" : ""}" data-wtday="${esc(d.day)}"
              title="${esc(formatDayTr(d.day))}: Odak ${fmtDuration(d.focus_seconds)} · Sapma ${fmtDuration(d.drift_seconds)}">
              <div class="wt-spark-stack">
                ${drH > 0 ? `<div class="wt-bar-drift" style="height:${Math.max(4, drH)}px;"></div>` : ""}
                ${fH > 0 ? `<div class="wt-bar-focus" style="height:${Math.max(4, fH)}px;"></div>` : ""}
              </div>
              <span class="wt-spark-lbl">${esc(d.weekday_short)}</span>
              <span class="wt-spark-num">${d.day_num}</span>
            </button>`;
        })
        .join("");

      spark.querySelectorAll(".wt-spark-col").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const target = btn.dataset.wtday;
          if (!target) return;
          await loadDay(target, true);
          renderDayPicker();
        });
      });
    }

    const obsEl = $("#wtObsList");
    if (obsEl) {
      obsEl.innerHTML = (t.observations || [])
        .map((o) => `<div class="wt-obs-pill">${esc(o)}</div>`)
        .join("");
    }

    const renderMiniBars = (el, list, color) => {
      if (!el) return;
      if (!list || list.length === 0) {
        el.innerHTML = `<div class="muted small">Kayıt yok</div>`;
        return;
      }
      const maxS = Math.max(60, ...list.map((x) => x.seconds || 0));
      el.innerHTML = list
        .slice(0, 3)
        .map((x) => {
          const w = Math.max(8, Math.round((x.seconds / maxS) * 100));
          return `
            <div class="wt-mini-row">
              <div class="wt-mini-top"><span>${esc(x.name)}</span><strong>${fmtDuration(x.seconds)}</strong></div>
              <div class="wt-mini-track"><div style="width:${w}%;background:${color};"></div></div>
            </div>`;
        })
        .join("");
    };
    renderMiniBars($("#wtFocusDrivers"), t.top_focus_drivers, "#30d158");
    renderMiniBars($("#wtTopDistractors"), t.top_distractors, "#ff453a");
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

    const PX_PER_HOUR = 68;
    const prevScroll = wrap.querySelector(".gcal-body-scroll")?.scrollTop;

    // Rich opaque Google Calendar–style solid palette (high contrast for pure white bold text!)
    function makeOpaqueGcalFill(hex) {
      const clean = String(hex || "#3b82f6").replace("#", "");
      if (clean.length !== 6) return "#2563eb";
      const r = parseInt(clean.slice(0, 2), 16);
      const g = parseInt(clean.slice(2, 4), 16);
      const b = parseInt(clean.slice(4, 6), 16);
      // Mix slightly toward rich dark jewel tone so pure white large text always has >= 5.5:1 contrast
      const dr = Math.round(r * 0.72 + 12);
      const dg = Math.round(g * 0.72 + 14);
      const db = Math.round(b * 0.72 + 20);
      return `rgb(${dr}, ${dg}, ${db})`;
    }

    // Google Calendar side-by-side sweep-line overlap column assignment
    function layoutDayBlocks(rawBlocks) {
      const items = (rawBlocks || []).map((blk, bIdx) => {
        const topPx = (blk.start_sec / 3600) * PX_PER_HOUR;
        const rawH = ((blk.end_sec - blk.start_sec) / 3600) * PX_PER_HOUR;
        const heightPx = Math.max(32, rawH - 2);
        return { blk, bIdx, topPx, bottomPx: topPx + heightPx, heightPx, col: 0, totalCols: 1 };
      });
      items.sort((a, b) => a.topPx - b.topPx || (b.bottomPx - a.bottomPx));

      // Partition into overlapping clusters
      let cluster = [];
      let clusterEnd = -1;
      const flushCluster = () => {
        if (!cluster.length) return;
        const colEnds = [];
        for (const it of cluster) {
          let assigned = -1;
          for (let c = 0; c < colEnds.length; c++) {
            if (colEnds[c] <= it.topPx + 1) {
              assigned = c;
              colEnds[c] = it.bottomPx;
              break;
            }
          }
          if (assigned === -1) {
            assigned = colEnds.length;
            colEnds.push(it.bottomPx);
          }
          it.col = assigned;
        }
        const total = Math.max(1, colEnds.length);
        for (const it of cluster) it.totalCols = total;
        cluster = [];
      };

      for (const it of items) {
        if (cluster.length === 0 || it.topPx < clusterEnd - 2) {
          cluster.push(it);
          clusterEnd = Math.max(clusterEnd, it.bottomPx);
        } else {
          flushCluster();
          cluster = [it];
          clusterEnd = it.bottomPx;
        }
      }
      flushCluster();
      return items;
    }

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
        const laidOut = layoutDayBlocks(d.blocks || []);
        const eventsHtml = laidOut
          .map(({ blk, bIdx, topPx, heightPx, col, totalCols }) => {
            const accentCol = blk.color || "#3b82f6";
            const solidBg = makeOpaqueGcalFill(accentCol);
            const showMeta = heightPx >= 46;
            const showParallel = heightPx >= 66 && blk.parallel_note;
            const leftPct = (col / totalCols) * 100;
            const widthPct = (1 / totalCols) * 100;
            return `
              <div
                class="gcal-event ${totalCols > 1 ? "side-by-side" : ""}"
                data-didx="${dIdx}"
                data-bidx="${bIdx}"
                style="top:${topPx.toFixed(1)}px;height:${heightPx.toFixed(1)}px;left:calc(${leftPct.toFixed(2)}% + 2px);width:calc(${widthPct.toFixed(2)}% - 4px);background:${solidBg};border-left:4.5px solid ${esc(accentCol)};"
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
    loadShield().catch(() => {});
  }

  async function loadShield() {
    const sh = await api("/api/shield");
    state.shieldData = sh;
    renderShieldCard(sh);
  }

  function renderShieldCard(sh) {
    if (!sh) return;
    const toggle = $("#shieldEnabledToggle");
    if (toggle) toggle.checked = Boolean(sh.enabled);

    const ytToggle = $("#shieldSmartYtToggle");
    if (ytToggle) ytToggle.checked = Boolean(sh.smart_yt_study);

    const bedToggle = $("#shieldBedtimeToggle");
    if (bedToggle) bedToggle.checked = Boolean(sh.bedtime_enabled);
    const bedSel = $("#shieldBedtimeStartSelect");
    if (bedSel && sh.bedtime_start) bedSel.value = sh.bedtime_start;

    const pill = $("#shieldLiveStatePill");
    if (pill) {
      pill.className = "mini-pill";
      if (sh.is_bedtime) {
        pill.textContent = `🌙 Uyku Kalkanı Aktif (${sh.bedtime_start || "22:00"}–${sh.bedtime_end || "06:00"})`;
        pill.classList.add("shield-bedtime");
      } else if (!sh.enabled) {
        pill.textContent = "Kapalı";
      } else if (sh.goal_reached) {
        pill.textContent = "🎉 Şişe Doldu · Kilit Açık";
        pill.classList.add("emerald");
      } else {
        pill.textContent = `🔒 Kilitli · ${fmtDuration(sh.remaining_seconds)} kaldı`;
        pill.classList.add("shield-locked");
      }
    }

    const extTxt = $("#shieldExtStatusText");
    if (extTxt) {
      if (sh.extension_shield_ready) {
        extTxt.innerHTML = `<span style="color:#63e686;font-weight:600;">● Chrome Kalkanı v${esc(sh.extension_version)} Bağlı</span> — yasaklı siteler anında engelleniyor.`;
      } else if (sh.extension_connected) {
        extTxt.innerHTML = `<span style="color:#ffb340;font-weight:600;">⚠ Chrome Eklentisi Eski Sürüm</span> — <code>chrome://extensions</code> açıp <strong>Lucid Local Bridge</strong> yanındaki ↻ Yenile butonuna bas.`;
      } else {
        extTxt.innerHTML = `<span style="color:#ffb340;font-weight:600;">⚠ Chrome Eklentisi Bekleniyor</span> — <code>chrome://extensions</code> → <em>Paketlenmemiş öğe yükle</em> → <code>lucid/chrome-extension</code> klasörünü seç (veya zaten yüklüyse ↻ Yenile).`;
      }
    }

    const chipsWrap = $("#shieldDomainChips");
    if (chipsWrap) {
      const doms = sh.blocked_domains || [];
      if (doms.length === 0) {
        chipsWrap.innerHTML = `<span class="muted small">Engelli site listesi boş — aşağıdan site ekleyebilirsin.</span>`;
      } else {
        chipsWrap.innerHTML = doms
          .map(
            (d) => `
          <span class="shield-chip">
            <span>${esc(d)}</span>
            <button type="button" class="shield-chip-del" data-dom="${esc(d)}" title="Listeden çıkar">✕</button>
          </span>`
          )
          .join("");

        chipsWrap.querySelectorAll(".shield-chip-del").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const target = btn.dataset.dom;
            const next = (state.shieldData?.blocked_domains || []).filter((x) => x !== target);
            try {
              const res = await api("/api/shield", {
                method: "PUT",
                body: JSON.stringify({ blocked_domains: next }),
              });
              state.shieldData = res.shield;
              renderShieldCard(res.shield);
              showToast(`${target} kalkan listesinden çıkarıldı`);
            } catch (err) {
              showToast(err.message);
            }
          });
        });
      }
    }

    const appToggle = $("#shieldAppBlockerToggle");
    if (appToggle) appToggle.checked = Boolean(sh.app_blocker_enabled);

    const appChipsWrap = $("#shieldAppChips");
    if (appChipsWrap) {
      const apps = sh.blocked_apps || [];
      if (apps.length === 0) {
        appChipsWrap.innerHTML = `<span class="muted small">Engelli Mac uygulaması yok — WhatsApp, Steam, Discord vb. ekleyebilirsin.</span>`;
      } else {
        appChipsWrap.innerHTML = apps
          .map(
            (a) => `
          <span class="shield-chip app-chip">
            <span>💻 ${esc(a)}</span>
            <button type="button" class="shield-chip-del shield-app-del" data-app="${esc(a)}" title="Listeden çıkar">✕</button>
          </span>`
          )
          .join("");

        appChipsWrap.querySelectorAll(".shield-app-del").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const target = btn.dataset.app;
            const next = (state.shieldData?.blocked_apps || []).filter((x) => x !== target);
            try {
              const res = await api("/api/shield", {
                method: "PUT",
                body: JSON.stringify({ blocked_apps: next }),
              });
              state.shieldData = res.shield;
              renderShieldCard(res.shield);
              showToast(`${target} uygulama kalkanından çıkarıldı`);
            } catch (err) {
              showToast(err.message);
            }
          });
        });
      }
    }

    const passesWrap = $("#shieldActivePassesWrap");
    const passesList = $("#shieldActivePasses");
    const passEntries = Object.values(sh.active_passes || {});
    if (passesWrap && passesList) {
      passesWrap.classList.toggle("hidden", passEntries.length === 0);
      passesList.innerHTML = passEntries
        .map((p) => {
          const disp = p.domain.startsWith("app:") ? `💻 ${p.domain.slice(4)}` : p.domain;
          return `
        <div class="shield-pass-row">
          <span>⏱ <strong>${esc(disp)}</strong> · ${fmtDuration(p.remaining_seconds)} kaldı</span>
          <button type="button" class="btn btn-sm btn-ghost shield-revoke-btn" data-dom="${esc(p.domain)}">🔒 Hemen Kilitle</button>
        </div>`;
        })
        .join("");

      passesList.querySelectorAll(".shield-revoke-btn").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            const res = await api("/api/shield/pass", {
              method: "DELETE",
              body: JSON.stringify({ domain: btn.dataset.dom }),
            });
            state.shieldData = res.shield;
            renderShieldCard(res.shield);
            showToast(`${btn.dataset.dom} tekrar kilitlendi 🔒`);
          } catch (err) {
            showToast(err.message);
          }
        });
      });
    }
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

    // Carry-over & Sync Bottle to Tasks buttons
    const carryBtn = $("#carryOverTasksBtn");
    if (carryBtn) {
      const prevCnt = Number(data.prev_unfinished_count || 0);
      carryBtn.classList.toggle("hidden", prevCnt === 0);
      carryBtn.textContent = `↩ Dünden Kalanları Taşı (${prevCnt})`;
    }

    const doneCount = tasks.filter((t) => t.completed).length;
    const plannedMins = tasks.reduce((acc, t) => acc + Number(t.target_minutes || 0), 0);
    const syncBtn = $("#syncBottleToTasksBtn");
    if (syncBtn) {
      const showSync = plannedMins >= 30 && plannedMins !== targetMins;
      syncBtn.classList.toggle("hidden", !showSync);
      syncBtn.textContent = `⇄ Şişeyi Görevlere Eşitle (${fmtHoursMin(plannedMins)})`;
      syncBtn.dataset.mins = String(plannedMins);
    }

    const progEl = $("#tasksProgressLabel");
    if (progEl) {
      if (tasks.length === 0) {
        progEl.textContent = "Her görevdeki sıvı, çalıştıkça soldaki odak şişene akar";
      } else {
        const planPart = plannedMins > 0 ? ` · Görev toplamı: ${fmtHoursMin(plannedMins)}` : "";
        progEl.textContent = `${doneCount} / ${tasks.length} tamamlandı${planPart}`;
      }
    }

    // Highlight bottle card subtly while any task is actively pouring into it!
    $(".bottle-card")?.classList.toggle("pouring-active", Boolean(b.any_flowing));

    const PLAT_LABELS = {
      gemini: "✦ Gemini",
      youtube: "▶ YouTube",
      google: "🔍 Google",
      uni: "📐 Sowiso / Uni",
      coding: "💻 Kod / Terminal",
      ai_other: "🤖 ChatGPT / Claude",
      reading: "📖 Okuma / PDF",
    };

    const listEl = $("#planTasksList");
    if (listEl) {
      if (tasks.length === 0) {
        listEl.innerHTML = `
          <div class="tasks-empty">
            Henüz görev eklenmedi. Yukarıdan görevini, süresini ve çalışacağın platformları (ör. Gemini + YouTube) seç — her görevin sıvı tankı sen çalıştıkça soldaki odak şişene akacak!
          </div>`;
      } else {
        const maxTaskMin = Math.max(60, ...tasks.map((t) => Number(t.target_minutes || 60)));
        listEl.innerHTML = tasks
          .map((t) => {
            const cat = TASK_CAT_LABELS[t.category] || TASK_CAT_LABELS.study;
            const isHigh = t.priority === "high";
            const targetMin = Number(t.target_minutes || 60);
            const spentSec = Number(t.spent_seconds || 0);
            const remSec = Number(t.remaining_seconds || 0);
            const remPct = Math.max(0, Math.min(100, Number(t.remaining_pct ?? 100)));
            const isEmpty = Boolean(t.completed) || remPct <= 0.5;
            const isFlowing = Boolean(t.is_flowing) && !isEmpty;
            const isRunning = Boolean(t.is_running);

            // Tank outer width scales proportionally to task duration (52% .. 100%)
            const tankScalePct = Math.max(52, Math.min(100, Math.round((targetMin / maxTaskMin) * 100)));

            const platsHtml = (t.platforms || [])
              .map((p) => `<span class="task-plat-badge">${esc(PLAT_LABELS[p] || p)}</span>`)
              .join("");
            const sourcesTxt = (t.matched_sources || []).length
              ? `Algılanan: ${t.matched_sources.join(" · ")}`
              : "";

            const progressText = isEmpty
              ? `✓ Tamamı şişeye aktı (${fmtDuration(spentSec || targetMin * 60)})`
              : `${fmtDuration(spentSec)} / ${fmtHoursMin(targetMin)} · ${fmtDuration(remSec)} kaldı`;

            return `
              <div class="task-row task-liquid-card ${t.completed ? "done" : ""} ${isHigh ? "high-prio" : ""} ${isFlowing ? "flowing" : ""}" data-tid="${t.id}">
                <div class="task-card-top">
                  <button class="task-check-btn ${t.completed ? "checked" : ""}" title="${t.completed ? "Tamamlanmadı yap" : "Tamamlandı işaretle"}">
                    ${t.completed ? "✓" : ""}
                  </button>
                  <div class="task-main">
                    <div class="task-title-line">
                      <span class="task-title">${esc(t.title)}</span>
                      ${isFlowing ? `<span class="flowing-pill">💧 Şişeye akıyor</span>` : ""}
                    </div>
                    <div class="task-meta">
                      <span class="task-cat-pill" style="color:${cat.color};border-color:${hexToRgba(cat.color, 0.32)};background:${hexToRgba(cat.color, 0.1)};">
                        ${cat.icon} ${esc(cat.label)}
                      </span>
                      <span class="task-dur-pill">⏱ Hedef: ${fmtHoursMin(targetMin)}</span>
                      ${platsHtml}
                    </div>
                  </div>
                  <div class="task-controls">
                    <button class="btn btn-sm ${isRunning ? "btn-primary" : "btn-ghost"} task-timer-btn" title="${isRunning ? "Sayacı durdur" : "Manuel çalışma sayacını başlat"}">
                      ${isRunning ? "⏸ Durdur" : "▶ Başlat"}
                    </button>
                    <button class="btn btn-sm btn-ghost task-plus15-btn" title="Bu görev için manuel +15 dk şişeye aktar">+15 dk</button>
                    <button class="task-icon-btn task-prio-btn ${isHigh ? "active" : ""}" title="Öncelikli yap / kaldır">★</button>
                    <button class="task-icon-btn task-del-btn" title="Görevi sil">✕</button>
                  </div>
                </div>

                <!-- Liquid Tank Bar (starts 100% full, drains LEFT toward the Focus Bottle!) -->
                <div class="task-liquid-wrap">
                  <div class="task-liquid-tank" style="width:${tankScalePct}%;">
                    <div class="task-liquid-fill ${isFlowing ? "animating" : ""} ${isEmpty ? "empty" : ""}" style="width:${remPct.toFixed(1)}%;"></div>
                    <div class="task-liquid-label">
                      <span>${esc(progressText)}</span>
                      <span>${isEmpty ? "Boşaldı" : `%${Math.round(remPct)} sıvı kaldı`}</span>
                    </div>
                  </div>
                  ${sourcesTxt ? `<div class="task-sources-hint">${esc(sourcesTxt)}</div>` : ""}
                </div>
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

          row.querySelector(".task-timer-btn")?.addEventListener("click", async () => {
            try {
              await api(`/api/tasks/${tid}/timer`, { method: "POST" });
              await loadPlan(state.selectedDay);
              showToast(task.is_running ? "Sayaç durduruldu — süre şişene eklendi" : "Odak sayacı başladı — sıvı şişene akıyor 💧");
            } catch (err) {
              showToast(err.message);
            }
          });

          row.querySelector(".task-plus15-btn")?.addEventListener("click", async () => {
            try {
              await api(`/api/tasks/${tid}/log`, {
                method: "POST",
                body: JSON.stringify({ delta_seconds: 900 }),
              });
              await loadPlan(state.selectedDay);
              showToast("+15 dk şişene aktarıldı 💧");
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

    requestAnimationFrame(drawTaskToBottlePipes);
    renderBottleHistory(data.history_7d);
    renderParkingLot(data.parking_lot || [], goalReached);
  }

  // 7-Day Mini Glass Bottles & Streak Ribbon
  function renderBottleHistory(hist) {
    if (!hist) return;
    const streak = Number(hist.streak_days || 0);
    const weekSec = Number(hist.week_focus_seconds || 0);
    const goalsHit = Number(hist.goals_hit_7d || 0);

    const streakEl = $("#bhStreakPill");
    if (streakEl) {
      streakEl.classList.toggle("active-streak", streak > 0);
      streakEl.textContent =
        streak > 0
          ? `🔥 ${streak} Günlük Seri`
          : "🎯 İlk Serini Başlat";
    }
    if ($("#bhWeekTotal")) $("#bhWeekTotal").textContent = `Son 7 Gün: ${fmtDuration(weekSec)} odak`;
    if ($("#bhGoalsHit")) $("#bhGoalsHit").textContent = `${goalsHit}/7 gün şişe %100 doldu · Güne geçmek için şişeye tıkla`;

    const row = $("#bhBottlesRow");
    if (!row) return;
    const days = hist.days || [];
    row.innerHTML = days
      .map((d, idx) => {
        const pct = Math.max(0, Math.min(100, Math.round(d.fill_pct || 0)));
        const isSel = d.day === state.selectedDay;
        const isFull = Boolean(d.goal_reached);
        // Mini bottle interior cavity: y=14..48 (34px height)
        const fillH = Math.round((pct / 100) * 34);
        const fillY = 48 - fillH;
        const waterCol = isFull ? "#30d158" : pct >= 55 ? "#38bdf8" : "#0a84ff";
        const clipId = `miniBottleClip_${idx}`;
        return `
          <button
            type="button"
            class="mini-bottle-day ${isSel ? "selected" : ""} ${isFull ? "full" : ""} ${d.is_today ? "today" : ""}"
            data-bday="${esc(d.day)}"
            title="${esc(formatDayTr(d.day))}: ${fmtDuration(d.focus_seconds)} / ${fmtHoursMin(d.target_minutes)} (%${pct})"
          >
            <svg class="mini-bottle-icon" viewBox="0 0 36 54" aria-hidden="true">
              <defs>
                <clipPath id="${clipId}">
                  <path d="M 13,8 L 13,14 C 13,16 6,19 6,24 L 6,44 C 6,47 8.5,49 11.5,49 L 24.5,49 C 27.5,49 30,47 30,44 L 30,24 C 30,19 23,16 23,14 L 23,8 Z" />
                </clipPath>
              </defs>
              <path d="M 13,8 L 13,14 C 13,16 6,19 6,24 L 6,44 C 6,47 8.5,49 11.5,49 L 24.5,49 C 27.5,49 30,47 30,44 L 30,24 C 30,19 23,16 23,14 L 23,8 Z"
                    fill="rgba(255,255,255,0.05)" stroke="${isFull ? "rgba(48,209,88,0.65)" : "rgba(255,255,255,0.24)"}" stroke-width="1.3" />
              <g clip-path="url(#${clipId})">
                ${fillH > 0 ? `<rect x="4" y="${fillY}" width="28" height="${fillH + 2}" fill="${waterCol}" opacity="0.88" />` : ""}
              </g>
              <rect x="11" y="4" width="14" height="4" rx="2" fill="rgba(255,255,255,0.22)" />
            </svg>
            <span class="mb-pct">${isFull ? "✓" : `%${pct}`}</span>
            <span class="mb-day">${esc(d.weekday_short)} ${d.day_num}</span>
          </button>`;
      })
      .join("");

    row.querySelectorAll(".mini-bottle-day").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const target = btn.dataset.bday;
        if (!target) return;
        await loadDay(target, true);
        renderDayPicker();
      });
    });
  }

  // Distraction Parking Lot ("Sonraya Park Ettiklerin")
  function renderParkingLot(items, goalReached) {
    const listEl = $("#parkingLotList");
    const countPill = $("#parkingCountPill");
    const subEl = $("#parkingLotSubtitle");
    if (!listEl) return;

    const pending = items.filter((i) => !i.done);
    if (countPill) {
      countPill.textContent = `${pending.length} bekliyor`;
      countPill.className = "mini-pill" + (goalReached && pending.length > 0 ? " emerald" : "");
    }
    if (subEl) {
      subEl.textContent = goalReached
        ? "🎉 Şişen doldu! Çalışırken park ettiğin tüm düşüncelere şimdi gönül rahatlığıyla bakabilirsin."
        : "Çalışırken aklına takılanları buraya park et — şişen dolunca dağılmadan tek tek bak.";
    }

    if (items.length === 0) {
      listEl.innerHTML = `<div class="muted small" style="padding:6px 2px;">Henüz park edilen bir fikir yok. Kalkan ekranından veya yukarıdan hızlıca ekleyebilirsin.</div>`;
      return;
    }

    listEl.innerHTML = items
      .map(
        (it) => `
      <div class="parking-row ${it.done ? "done" : ""}" data-pid="${it.id}">
        <button type="button" class="task-check-btn ${it.done ? "checked" : ""}" title="${it.done ? "Bekliyor yap" : "Bakıldı işaretle"}">
          ${it.done ? "✓" : ""}
        </button>
        <div style="flex:1;min-width:0;">
          <div class="parking-row-text">
            ${
              it.source_url && goalReached
                ? `<a href="${esc(it.source_url)}" target="_blank" rel="noopener" style="color:#7dd3fc;text-decoration:none;">${esc(it.text)} ↗</a>`
                : esc(it.text)
            }
          </div>
          <div class="muted" style="font-size:11px;margin-top:2px;">
            ${esc(formatDayTr(it.day))}${it.source_domain ? ` · ${esc(it.source_domain)}` : ""}
            ${it.source_url && !goalReached ? " · 🔒 Şişe dolunca link açılır" : ""}
          </div>
        </div>
        <button type="button" class="task-icon-btn park-del-btn" title="Sil">✕</button>
      </div>`
      )
      .join("");

    listEl.querySelectorAll(".parking-row").forEach((row) => {
      const pid = Number(row.dataset.pid);
      row.querySelector(".task-check-btn")?.addEventListener("click", async () => {
        try {
          await api(`/api/parking-lot/${pid}`, { method: "PUT", body: JSON.stringify({}) });
          await loadPlan(state.selectedDay);
        } catch (err) {
          showToast(err.message);
        }
      });
      row.querySelector(".park-del-btn")?.addEventListener("click", async () => {
        try {
          await api(`/api/parking-lot/${pid}`, { method: "DELETE" });
          await loadPlan(state.selectedDay);
        } catch (err) {
          showToast(err.message);
        }
      });
    });
  }

  // Draws real translucent curved SVG glass pipes from each Task Liquid Tube into the lowered Focus Bottle neck!
  function drawTaskToBottlePipes() {
    const svg = $("#planPipesSvg");
    const ws = $("#planWorkspace");
    const bottleSvg = $("#focusBottleSvg");
    if (!svg || !ws || !bottleSvg || state.currentView !== "plan") return;

    const wsRect = ws.getBoundingClientRect();
    if (wsRect.width < 920 || wsRect.height < 100) {
      svg.innerHTML = "";
      return;
    }

    const bottleRect = bottleSvg.getBoundingClientRect();
    const tanks = Array.from(ws.querySelectorAll(".task-liquid-card"));
    if (tanks.length === 0) {
      svg.innerHTML = "";
      return;
    }

    svg.setAttribute("viewBox", `0 0 ${wsRect.width} ${wsRect.height}`);
    svg.setAttribute("width", String(wsRect.width));
    svg.setAttribute("height", String(wsRect.height));

    // Exact center of Focus Bottle glass mouth (in viewBox 260x370, neck center is x=120, y=30)
    const endX = bottleRect.left - wsRect.left + bottleRect.width * (120 / 260);
    const endY = bottleRect.top - wsRect.top + bottleRect.height * (32 / 370);
    const bottleCardRect = ws.querySelector(".bottle-card")?.getBoundingClientRect();
    const gapX = bottleCardRect
      ? bottleCardRect.right - wsRect.left + 14
      : endX + 180;

    const defs = `
      <defs>
        <linearGradient id="pipeLiquidGrad" x1="1" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#7dd3fc" />
          <stop offset="55%" stop-color="#38bdf8" />
          <stop offset="100%" stop-color="#0a84ff" />
        </linearGradient>
        <filter id="pipeGlow" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="2.5" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>`;

    const paths = [];
    let anyFlowing = false;

    tanks.forEach((card, idx) => {
      const tank = card.querySelector(".task-liquid-tank");
      if (!tank) return;
      const tRect = tank.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      const startX = cardRect.left - wsRect.left;
      const startY = tRect.top - wsRect.top + tRect.height / 2;
      const isFlowing = card.classList.contains("flowing");
      const isDone = card.classList.contains("done");
      if (isFlowing) anyFlowing = true;

      // Smooth S-curve glass conduit routed cleanly through the gap above & into the bottle mouth!
      const laneOffset = (idx % 4) * 5 - 7;
      const midX = gapX + laneOffset;
      const archY = Math.min(startY, endY - 42) - Math.min(28, idx * 4);
      const d =
        `M ${startX.toFixed(1)},${startY.toFixed(1)} ` +
        `C ${(startX - 24).toFixed(1)},${startY.toFixed(1)} ${midX.toFixed(1)},${startY.toFixed(1)} ${midX.toFixed(1)},${archY.toFixed(1)} ` +
        `C ${midX.toFixed(1)},${(endY - 58).toFixed(1)} ${endX.toFixed(1)},${(endY - 58).toFixed(1)} ${endX.toFixed(1)},${endY.toFixed(1)}`;

      // Outer frosted glass pipe wall + inner reflection highlight
      paths.push(`
        <path d="${d}" fill="none" stroke="rgba(255,255,255,${isFlowing ? "0.22" : "0.10"})" stroke-width="${isFlowing ? "7" : "5"}" stroke-linecap="round" />
        <path d="${d}" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="1.2" stroke-linecap="round" />
        <circle cx="${startX.toFixed(1)}" cy="${startY.toFixed(1)}" r="3.5" fill="${isFlowing ? "#7dd3fc" : "rgba(255,255,255,0.28)"}" />
      `);

      if (isFlowing) {
        // Live animated flowing liquid stream inside the glass pipe!
        paths.push(`
          <path d="${d}" fill="none" stroke="rgba(56, 189, 248, 0.35)" stroke-width="4.2" stroke-linecap="round" />
          <path class="pipe-flow-stream" d="${d}" fill="none" stroke="url(#pipeLiquidGrad)" stroke-width="3.6" stroke-linecap="round" stroke-dasharray="14 10" filter="url(#pipeGlow)" />
        `);
      } else if (!isDone) {
        paths.push(`
          <path d="${d}" fill="none" stroke="rgba(56, 189, 248, 0.12)" stroke-width="2.2" stroke-linecap="round" />
        `);
      }
    });

    // Glass manifold collar at the Focus Bottle mouth (+ glowing splash when pouring!)
    paths.push(`
      <circle cx="${endX.toFixed(1)}" cy="${endY.toFixed(1)}" r="${anyFlowing ? "7" : "4.5"}"
              fill="${anyFlowing ? "rgba(56, 189, 248, 0.85)" : "rgba(255, 255, 255, 0.22)"}"
              ${anyFlowing ? 'filter="url(#pipeGlow)"' : ""} />
    `);

    svg.innerHTML = defs + paths.join("");
  }

  window.addEventListener("resize", () => {
    if (state.currentView === "plan") requestAnimationFrame(drawTaskToBottlePipes);
  });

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

  // ---------- Obsidian-Grade Clustered Force-Directed Dot Graph ----------
  const graphEngine = (() => {
    let canvas, ctx, wrapEl;
    let width = 800, height = 560;
    let nodes = [];
    let links = [];
    let clusterMeta = new Map(); // cluster_id -> { label, color, ax, ay, count }
    let rafId = null;

    const DEFAULT_PHYSICS = {
      clusterSep: 1.6,
      repelForce: 1.4,
      linkForce: 1.0,
      linkDist: 135,
      centerForce: 0.3,
      aiOnlyLinks: false,
      showClusterTitles: true,
      showAllLabels: false,
    };
    let phys = { ...DEFAULT_PHYSICS };

    // Camera transform (smooth interpolation targets)
    let camX = 0, camY = 0, zoom = 1;
    let targetCamX = null, targetCamY = null, targetZoom = null;
    let alpha = 1.0;

    let hoveredId = null;
    let hoveredClusterId = null;
    let clusterHitBoxes = []; // [{ cid, x, y, w, h }] in world coords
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

    function recomputeClusterAnchors() {
      const counts = new Map();
      const info = new Map();
      for (const n of nodes) {
        const cid = n.cluster_id || "general";
        counts.set(cid, (counts.get(cid) || 0) + 1);
        if (!info.has(cid)) {
          info.set(cid, {
            label: n.cluster_label || "Genel",
            color: n.cluster_color || "#94a3b8",
          });
        }
      }
      const cids = Array.from(counts.keys()).sort((a, b) => (counts.get(b) || 0) - (counts.get(a) || 0));
      const K = Math.max(1, cids.length);
      // Spacious ring radius scaled cleanly by node count & user's Cluster Separation slider!
      const baseRing = (280 + Math.sqrt(Math.max(10, nodes.length)) * 34) * phys.clusterSep;

      clusterMeta = new Map();
      cids.forEach((cid, idx) => {
        // Place clusters in distinct corners / sectors (top-left, top-right, bottom-right, bottom-left, etc.)
        const angle = (idx / K) * Math.PI * 2 - Math.PI * 0.75;
        const ax = K === 1 ? 0 : Math.cos(angle) * baseRing;
        const ay = K === 1 ? 0 : Math.sin(angle) * baseRing * 0.82;
        clusterMeta.set(cid, {
          ...info.get(cid),
          ax,
          ay,
          count: counts.get(cid) || 0,
        });
      });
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

      // Preliminary node list to compute semantic island anchors first
      nodes = rawNodes.map((n) => ({ ...n }));
      recomputeClusterAnchors();

      const perClusterIdx = new Map();
      nodes = rawNodes.map((n) => {
        const cid = n.cluster_id || "general";
        const cm = clusterMeta.get(cid) || { ax: 0, ay: 0 };
        const ci = perClusterIdx.get(cid) || 0;
        perClusterIdx.set(cid, ci + 1);

        const prev = oldPos.get(n.id);
        const r = 30 * Math.sqrt(ci + 1);
        const angle = ci * goldenAngle;
        const deg = degree.get(n.id) || 0;
        const totalMin = Math.max(0, (n.total_seconds || n.duration_seconds || 0) / 60);
        const radius = Math.min(18, 5.8 + Math.min(5.5, deg * 0.95) + Math.min(6.5, Math.sqrt(totalMin) * 0.5));
        return {
          ...n,
          x: prev ? prev.x : cm.ax + Math.cos(angle) * r,
          y: prev ? prev.y : cm.ay + Math.sin(angle) * r,
          vx: prev ? prev.vx * 0.25 : 0,
          vy: prev ? prev.vy * 0.25 : 0,
          degree: deg,
          radius,
        };
      });

      const nodeMap = new Map(nodes.map((n) => [n.id, n]));
      links = rawLinks
        .filter((l) => nodeMap.has(l.source) && nodeMap.has(l.target))
        .map((l) => ({ ...l, sNode: nodeMap.get(l.source), tNode: nodeMap.get(l.target) }));

      alpha = hadPrev ? 0.5 : 1.0;

      // Pre-warm physics synchronously on first open so separated topic islands are immediately crisp!
      if (!hadPrev && nodes.length > 0) {
        for (let step = 0; step < 110; step++) {
          tick(true);
        }
        alpha = 0.22;
      }
    }

    function setPhysics(patch) {
      const sepChanged = patch.clusterSep !== undefined && patch.clusterSep !== phys.clusterSep;
      phys = { ...phys, ...patch };
      if (sepChanged) {
        recomputeClusterAnchors();
      }
      alpha = Math.max(alpha, 0.72);
    }

    function resetPhysics() {
      phys = { ...DEFAULT_PHYSICS };
      recomputeClusterAnchors();
      alpha = 0.85;
      return { ...phys };
    }

    function fitToView() {
      if (nodes.length === 0 || width < 40 || height < 40) {
        camX = 0; camY = 0; zoom = 1;
        targetCamX = null; targetCamY = null; targetZoom = null;
        return;
      }
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const n of nodes) {
        minX = Math.min(minX, n.x - 85);
        maxX = Math.max(maxX, n.x + 85);
        minY = Math.min(minY, n.y - 70);
        maxY = Math.max(maxY, n.y + 65);
      }
      const spanX = Math.max(220, maxX - minX);
      const spanY = Math.max(220, maxY - minY);
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      const nextZoom = Math.max(0.24, Math.min(1.25, Math.min((width - 70) / spanX, (height - 70) / spanY)));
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

    function focusCluster(clusterId) {
      if (!clusterId) {
        fitToView();
        return;
      }
      const cNodes = nodes.filter((n) => (n.cluster_id || "general") === clusterId);
      if (cNodes.length === 0) return;
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const n of cNodes) {
        minX = Math.min(minX, n.x - 85);
        maxX = Math.max(maxX, n.x + 85);
        minY = Math.min(minY, n.y - 75);
        maxY = Math.max(maxY, n.y + 65);
      }
      const spanX = Math.max(220, maxX - minX);
      const spanY = Math.max(200, maxY - minY);
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      targetZoom = Math.max(0.45, Math.min(1.55, Math.min((width - 80) / spanX, (height - 80) / spanY)));
      targetCamX = -cx * targetZoom;
      targetCamY = -cy * targetZoom;
    }

    function nodeMatchesFilter(n) {
      if (state.activeClusterFilter && (n.cluster_id || "general") !== state.activeClusterFilter) {
        return false;
      }
      if (state.activeTagFilter && !(n.tags || []).includes(state.activeTagFilter)) {
        return false;
      }
      if (state.graphSearch) {
        const q = state.graphSearch.toLowerCase();
        const logsHay = (n.logs || []).map((lg) => `${lg.title} ${lg.source}`).join(" ");
        const hay = `${n.title} ${n.cluster_label || ""} ${n.recall_note || ""} ${n.summary || ""} ${logsHay} ${(n.tags || []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }

    function tick(prewarm = false) {
      const N = nodes.length;
      if (N === 0) return;
      if (!prewarm && alpha < 0.004 && !draggingNode) return;

      const strength = Math.max(0.1, alpha);
      const repelScale = phys.repelForce;
      const linkScale = phys.linkForce;
      const baseDist = phys.linkDist;
      const centerPull = 0.0045 * phys.centerForce;
      const clusterPull = 0.018 * Math.min(2.2, Math.max(0, phys.clusterSep));

      // 1. Repulsion (stronger between different clusters so islands stay cleanly separated!)
      for (let i = 0; i < N; i++) {
        for (let j = i + 1; j < N; j++) {
          const a = nodes[i];
          const b = nodes[j];
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let dist2 = dx * dx + dy * dy;
          if (dist2 > 520000) continue; // spatial cutoff keeps 150+ nodes 60fps smooth!
          let dist = Math.sqrt(dist2);
          if (dist < 1) {
            dx = (i % 2 === 0 ? 1 : -1) * 0.5;
            dy = (j % 2 === 0 ? 1 : -1) * 0.5;
            dist = 1;
          }
          const sameCluster = a.cluster_id === b.cluster_id;
          const effDist = Math.max(28, dist);
          const minSep = a.radius + b.radius + (sameCluster ? 42 : 95);
          let force = ((sameCluster ? 2800 : 4800) * repelScale / (effDist * effDist)) * strength;
          if (dist < minSep) {
            force += (minSep - dist) * 0.075 * repelScale * strength;
          }
          force = Math.min(8.5, force);
          const fx = (dx / dist) * force;
          const fy = (dy / dist) * force;
          if (draggingNode !== a) { a.vx -= fx; a.vy -= fy; }
          if (draggingNode !== b) { b.vx += fx; b.vy += fy; }
        }
      }

      // 2. Spring attraction on links (gentle cross-cluster links so they bridge islands without collapsing them!)
      for (const l of links) {
        if (phys.aiOnlyLinks && l.type === "tag") continue;
        const a = l.sNode;
        const b = l.tNode;
        const sameCluster = a.cluster_id === b.cluster_id;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const targetDist = sameCluster
          ? (l.type === "ai" ? baseDist * 0.78 : baseDist)
          : baseDist * 2.2;
        const kBase = l.type === "ai" ? 0.018 : 0.008;
        const k = (sameCluster ? kBase : kBase * 0.22) * linkScale;
        const force = Math.max(-5.5, Math.min(5.5, (dist - targetDist) * k * strength));
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        if (draggingNode !== a) { a.vx += fx; a.vy += fy; }
        if (draggingNode !== b) { b.vx -= fx; b.vy -= fy; }
      }

      // 3. Semantic Island Anchor Gravity + Center Pull + Damping
      const maxV = 11;
      for (const n of nodes) {
        if (draggingNode === n) continue;
        const cm = clusterMeta.get(n.cluster_id || "general");
        if (cm && clusterPull > 0) {
          n.vx += (cm.ax - n.x) * clusterPull * strength;
          n.vy += (cm.ay - n.y) * clusterPull * strength;
        }
        if (centerPull > 0) {
          n.vx += -n.x * centerPull * strength;
          n.vy += -n.y * centerPull * strength;
        }
        n.vx *= 0.80;
        n.vy *= 0.80;
        const speed = Math.sqrt(n.vx * n.vx + n.vy * n.vy);
        if (speed > maxV) {
          n.vx = (n.vx / speed) * maxV;
          n.vy = (n.vy / speed) * maxV;
        }
        n.x += n.vx;
        n.y += n.vy;
      }

      if (!draggingNode) {
        alpha *= prewarm ? 0.985 : 0.986;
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
          if (phys.aiOnlyLinks && l.type === "tag") return;
          if (l.source === focusId) connectedSet.add(l.target);
          if (l.target === focusId) connectedSet.add(l.source);
        });
      }

      // 0. Clickable Cluster Island Halos & Region Titles (#9 Cluster Focus!)
      clusterHitBoxes = [];
      if (phys.showClusterTitles && phys.clusterSep >= 0.35) {
        const boundsByCluster = new Map();
        for (const n of nodes) {
          const cid = n.cluster_id || "general";
          const b = boundsByCluster.get(cid) || {
            cid,
            sumX: 0, sumY: 0, minY: Infinity, count: 0,
            label: n.cluster_label || "Genel",
            color: n.cluster_color || "#94a3b8",
          };
          b.sumX += n.x;
          b.sumY += n.y;
          b.minY = Math.min(b.minY, n.y);
          b.count += 1;
          boundsByCluster.set(cid, b);
        }
        for (const b of boundsByCluster.values()) {
          if (b.count < 1) continue;
          const cx = b.sumX / b.count;
          const cy = b.sumY / b.count;
          const isFocusedC = state.activeClusterFilter === b.cid;
          const isOtherC = Boolean(state.activeClusterFilter) && !isFocusedC;
          const isHoveredC = hoveredClusterId === b.cid;

          // Soft ambient nebula aura per island
          const auraR = 90 + Math.sqrt(b.count) * 44;
          const grad = ctx.createRadialGradient(cx, cy, 10, cx, cy, auraR);
          grad.addColorStop(0, hexToRgba(b.color, isOtherC ? 0.018 : isFocusedC ? 0.14 : focusId ? 0.03 : 0.085));
          grad.addColorStop(1, "rgba(0,0,0,0)");
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
          ctx.fill();

          // Crisp clickable floating island header pill above cluster
          const titleSize = Math.max(12, Math.min(25, 14.5 / Math.max(0.45, zoom)));
          ctx.font = `700 ${titleSize.toFixed(1)}px -apple-system, BlinkMacSystemFont, "SF Pro Display", sans-serif`;
          ctx.textAlign = "center";
          const hdrText = `${b.label.toUpperCase()} (${b.count})`;
          const tw = ctx.measureText(hdrText).width;
          const padX = 12 / Math.max(0.55, zoom);
          const padY = 6 / Math.max(0.55, zoom);
          const bx = cx - tw / 2 - padX;
          const by = b.minY - 26 - titleSize - padY * 0.6;
          const bw = tw + padX * 2;
          const bh = titleSize + padY * 2;

          clusterHitBoxes.push({ cid: b.cid, x: bx, y: by, w: bw, h: bh });

          if (isFocusedC || isHoveredC) {
            ctx.fillStyle = hexToRgba(b.color, isFocusedC ? 0.24 : 0.14);
            drawRoundedRect(bx, by, bw, bh, bh / 2);
            ctx.fill();
            ctx.strokeStyle = hexToRgba(b.color, isFocusedC ? 0.85 : 0.55);
            ctx.lineWidth = 1.4 / Math.max(0.5, zoom);
            ctx.stroke();
          }

          ctx.fillStyle = hexToRgba(b.color, isOtherC ? 0.28 : isFocusedC || isHoveredC ? 1 : focusId ? 0.35 : 0.92);
          ctx.fillText(hdrText, cx, b.minY - 26);
        }
      }

      // 1. Draw links
      for (const l of links) {
        if (phys.aiOnlyLinks && l.type === "tag") continue;
        const a = l.sNode;
        const b = l.tNode;
        const bothMatch = nodeMatchesFilter(a) && nodeMatchesFilter(b);
        const isHighlighted = focusId && (l.source === focusId || l.target === focusId);
        const sameCluster = a.cluster_id === b.cluster_id;

        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        if (l.type === "ai") {
          if (isHighlighted) {
            ctx.strokeStyle = "rgba(10, 132, 255, 0.96)";
            ctx.lineWidth = 2.2 / Math.max(0.6, zoom);
          } else if (focusId) {
            ctx.strokeStyle = "rgba(10, 132, 255, 0.05)";
            ctx.lineWidth = 0.8;
          } else {
            ctx.strokeStyle = bothMatch
              ? (sameCluster ? "rgba(10, 132, 255, 0.44)" : "rgba(10, 132, 255, 0.14)")
              : "rgba(10, 132, 255, 0.04)";
            ctx.lineWidth = sameCluster ? 1.35 : 0.9;
          }
        } else if (l.type === "manual") {
          if (isHighlighted) {
            ctx.strokeStyle = "rgba(191, 90, 242, 0.92)";
            ctx.lineWidth = 2.0 / Math.max(0.6, zoom);
          } else {
            ctx.strokeStyle = bothMatch && !focusId ? "rgba(191, 90, 242, 0.32)" : "rgba(191, 90, 242, 0.05)";
            ctx.lineWidth = 1.1;
          }
        } else {
          if (isHighlighted) {
            ctx.strokeStyle = "rgba(161, 161, 170, 0.65)";
            ctx.lineWidth = 1.2;
          } else {
            ctx.strokeStyle = bothMatch && !focusId
              ? (sameCluster ? "rgba(161, 161, 170, 0.16)" : "rgba(161, 161, 170, 0.05)")
              : "rgba(161, 161, 170, 0.03)";
            ctx.lineWidth = 0.8;
          }
        }
        ctx.stroke();
      }

      // 2. Draw nodes (colored by Semantic Island so every domain pops clearly!)
      const denseMode = nodes.length > 45;
      for (const n of nodes) {
        const matches = nodeMatchesFilter(n);
        const isSelected = n.id === state.selectedDotId;
        const isHovered = n.id === hoveredId;
        const isNeighbor = focusId && connectedSet.has(n.id);
        const isDimmed = !matches || (focusId && !isNeighbor);

        const baseColor = n.cluster_color || TYPE_COLORS[n.source_type] || "#0a84ff";
        ctx.globalAlpha = isDimmed ? 0.12 : 1;

        if (isSelected || isHovered || (n.degree >= 4 && !isDimmed)) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, n.radius + (isSelected || isHovered ? 9 : 4), 0, Math.PI * 2);
          ctx.fillStyle = hexToRgba(baseColor, isSelected || isHovered ? 0.34 : 0.16);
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

        // Anti-clutter Obsidian label reveal: overview shows hubs + hovered/neighbors; zooming in reveals all!
        const showLabel =
          isSelected ||
          isHovered ||
          isNeighbor ||
          phys.showAllLabels ||
          (denseMode ? zoom >= 0.88 || (zoom >= 0.55 && n.radius >= 12.5) : zoom >= 0.58 || n.radius >= 10);

        if (showLabel && !isDimmed) {
          const shortLabel = n.title.length > 32 ? n.title.slice(0, 30) + "…" : n.title;
          const fontSize = isSelected || isHovered ? 13 : 11;
          ctx.font = `${isSelected || isHovered ? "600" : "500"} ${fontSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
          ctx.textAlign = "center";
          const ly = n.y + n.radius + 15;

          if (isSelected || isHovered) {
            const tw = ctx.measureText(shortLabel).width;
            ctx.fillStyle = "rgba(14, 16, 22, 0.92)";
            drawRoundedRect(n.x - tw / 2 - 8, ly - fontSize, tw + 16, fontSize + 8, 7);
            ctx.fill();
            ctx.strokeStyle = hexToRgba(baseColor, 0.65);
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.fillStyle = "#ffffff";
          } else {
            ctx.fillStyle = isNeighbor ? "#f5f5f7" : "rgba(229, 229, 234, 0.86)";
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
        const hitR = n.radius + 8 / Math.max(0.45, zoom);
        if (dx * dx + dy * dy <= hitR * hitR) {
          return n;
        }
      }
      return null;
    }

    function hitTestCluster(mx, my) {
      const w = screenToWorld(mx, my);
      for (let i = clusterHitBoxes.length - 1; i >= 0; i--) {
        const box = clusterHitBoxes[i];
        if (w.x >= box.x && w.x <= box.x + box.w && w.y >= box.y && w.y <= box.y + box.h) {
          return box.cid;
        }
      }
      return null;
    }

    function getCanvasCoords(e) {
      const rect = canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    }

    let downClusterId = null;

    function onMouseDown(e) {
      const pos = getCanvasCoords(e);
      const hit = hitTest(pos.x, pos.y);
      downClusterId = hit ? null : hitTestCluster(pos.x, pos.y);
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
      hoveredClusterId = hit ? null : hitTestCluster(pos.x, pos.y);
      canvas.style.cursor = hit || hoveredClusterId ? "pointer" : "grab";
    }

    function onMouseUp(e) {
      if (draggingNode && !dragMoved) {
        selectDot(draggingNode.id, false);
      } else if (downClusterId && !dragMoved) {
        selectCluster(state.activeClusterFilter === downClusterId ? "" : downClusterId);
      } else if (isPanning && !dragMoved && e.target === canvas) {
        selectDot(null, false);
      }
      draggingNode = null;
      downClusterId = null;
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
      zoom = Math.max(0.18, Math.min(2.8, zoom * factor));
      camX = pos.x - width / 2 - before.x * zoom;
      camY = pos.y - height / 2 - before.y * zoom;
    }

    return { init, resize, setData, start, fitToView, focusNode, focusCluster, setPhysics, resetPhysics };
  })();

  function getLocalTodayIso() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function shiftIsoDate(isoStr, deltaDays) {
    const dt = new Date(`${isoStr}T12:00:00`);
    dt.setDate(dt.getDate() + deltaDays);
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, "0");
    const d = String(dt.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function getDotDaysSet(dot) {
    const s = new Set();
    for (const grp of dot.day_breakdown || []) {
      if (grp.day) s.add(grp.day);
    }
    if (dot.day) s.add(dot.day);
    if (dot.last_day) s.add(dot.last_day);
    return s;
  }

  function formatGraphDayFilterLabel(val) {
    if (!val || val === "all") return "Tüm Günler";
    if (val === "today") return "Bugün";
    if (val === "3d") return "Son 3 Gün";
    if (val === "7d") return "Son 7 Gün";
    if (val === "14d") return "Son 14 Gün";
    if (val.startsWith("day:")) return formatDayTr(val.slice(4));
    return val;
  }

  function getFilteredGraphSlice() {
    const allNodes = state.graphData.nodes || [];
    const allLinks = state.graphData.links || [];
    const filter = state.graphDayFilter || "all";

    if (filter === "all") {
      return {
        nodes: allNodes,
        links: allLinks,
        tags: state.graphData.tags || [],
      };
    }

    const todayIso = getLocalTodayIso();
    let matchDay = () => true;
    if (filter === "today") {
      matchDay = (d) => d === todayIso;
    } else if (filter === "3d") {
      const cut = shiftIsoDate(todayIso, -2);
      matchDay = (d) => d >= cut && d <= todayIso;
    } else if (filter === "7d") {
      const cut = shiftIsoDate(todayIso, -6);
      matchDay = (d) => d >= cut && d <= todayIso;
    } else if (filter === "14d") {
      const cut = shiftIsoDate(todayIso, -13);
      matchDay = (d) => d >= cut && d <= todayIso;
    } else if (filter.startsWith("day:")) {
      const exact = filter.slice(4);
      matchDay = (d) => d === exact;
    }

    const nodes = [];
    const idSet = new Set();
    for (const n of allNodes) {
      const days = getDotDaysSet(n);
      let ok = false;
      for (const d of days) {
        if (matchDay(d)) {
          ok = true;
          break;
        }
      }
      if (!ok) continue;

      let sliceSec = 0;
      for (const grp of n.day_breakdown || []) {
        if (matchDay(grp.day)) sliceSec += Number(grp.total_seconds || 0);
      }
      nodes.push({
        ...n,
        filtered_seconds: sliceSec > 0 ? sliceSec : Number(n.total_seconds || n.duration_seconds || 0),
        total_seconds: sliceSec > 0 ? sliceSec : Number(n.total_seconds || n.duration_seconds || 0),
      });
      idSet.add(n.id);
    }

    const links = allLinks.filter((l) => idSet.has(l.source) && idSet.has(l.target));

    const tagCounts = new Map();
    for (const n of nodes) {
      for (const t of n.tags || []) {
        tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
      }
    }
    const tags = Array.from(tagCounts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));

    return { nodes, links, tags };
  }

  function renderGraphDayBar() {
    const allNodes = state.graphData.nodes || [];
    const dayCounts = new Map();
    for (const n of allNodes) {
      for (const d of getDotDaysSet(n)) {
        dayCounts.set(d, (dayCounts.get(d) || 0) + 1);
      }
    }
    const sortedDays = Array.from(dayCounts.keys()).sort((a, b) => b.localeCompare(a));
    state.graphAvailableDays = sortedDays;

    const todayIso = getLocalTodayIso();
    const filter = state.graphDayFilter || "all";

    // Highlight preset pills
    $$("#graphDayPresets .pill").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.gday === filter);
    });

    // Populate specific day dropdown
    const sel = $("#graphDaySelect");
    if (sel) {
      const opts = [
        `<option value="all">📅 Gün seç (${sortedDays.length} gün)</option>`,
        ...sortedDays.map((d) => {
          const cnt = dayCounts.get(d) || 0;
          const prefix = d === todayIso ? "Bugün · " : "";
          return `<option value="day:${esc(d)}">${esc(prefix + formatDayTr(d))} (${cnt} dot)</option>`;
        }),
      ];
      sel.innerHTML = opts.join("");
      sel.value = filter.startsWith("day:") && sortedDays.includes(filter.slice(4)) ? filter : "all";
    }

    // Update Prev / Next day step buttons
    const prevBtn = $("#graphPrevDayBtn");
    const nextBtn = $("#graphNextDayBtn");
    if (prevBtn && nextBtn) {
      if (sortedDays.length === 0) {
        prevBtn.disabled = true;
        nextBtn.disabled = true;
      } else if (filter.startsWith("day:")) {
        const idx = sortedDays.indexOf(filter.slice(4));
        // sortedDays is newest-first: prev = older (idx + 1), next = newer (idx - 1)
        prevBtn.disabled = idx === -1 || idx >= sortedDays.length - 1;
        nextBtn.disabled = idx <= 0;
      } else {
        prevBtn.disabled = false;
        nextBtn.disabled = true;
      }
    }

    const slice = getFilteredGraphSlice();
    const lbl = $("#graphDayCountLabel");
    if (lbl) {
      lbl.textContent =
        filter === "all"
          ? `${allNodes.length} dot · ${sortedDays.length} gün`
          : `${slice.nodes.length} / ${allNodes.length} dot`;
    }
  }

  function applyGraphDayFilter(filterVal, shouldFit = true) {
    state.graphDayFilter = filterVal || "all";
    const slice = getFilteredGraphSlice();

    if (state.selectedDotId && !slice.nodes.some((n) => n.id === state.selectedDotId)) {
      state.selectedDotId = null;
    }
    if (state.activeTagFilter && !slice.tags.some((t) => t.tag === state.activeTagFilter)) {
      state.activeTagFilter = "";
    }
    if (state.activeClusterFilter && !slice.nodes.some((n) => (n.cluster_id || "general") === state.activeClusterFilter)) {
      state.activeClusterFilter = "";
    }

    graphEngine.setData(slice.nodes, slice.links);
    if (shouldFit) {
      if (state.activeClusterFilter) {
        graphEngine.focusCluster(state.activeClusterFilter);
      } else {
        graphEngine.fitToView();
      }
    }
    renderGraphDayBar();
    renderGraphClusterBar(slice.nodes);
    renderGraphTagBar(slice.tags, slice.nodes.length);
    renderGraphInspector();
  }

  // #9: Clickable Cluster Island Focus
  function renderGraphClusterBar(nodes) {
    const bar = $("#graphClusterBar");
    if (!bar) return;
    const map = new Map();
    for (const n of nodes || []) {
      const cid = n.cluster_id || "general";
      const cur = map.get(cid) || {
        cid,
        label: n.cluster_label || "Genel",
        color: n.cluster_color || "#94a3b8",
        count: 0,
      };
      cur.count += 1;
      map.set(cid, cur);
    }
    const clusters = Array.from(map.values()).sort((a, b) => b.count - a.count);
    if (clusters.length <= 1) {
      bar.innerHTML = "";
      return;
    }
    const curC = state.activeClusterFilter || "";
    bar.innerHTML = [
      `<button type="button" class="cluster-pill ${curC === "" ? "active" : ""}" data-cid="">🌌 Tüm Kümeler</button>`,
      ...clusters.map(
        (c) => `
        <button type="button" class="cluster-pill ${curC === c.cid ? "active" : ""}" data-cid="${esc(c.cid)}"
          style="${curC === c.cid ? `border-color:${esc(c.color)};background:${hexToRgba(c.color, 0.2)};color:#fff;` : ""}">
          <span class="cluster-pill-dot" style="background:${esc(c.color)};"></span>
          <span>${esc(c.label)}</span>
          <span class="cluster-pill-cnt">${c.count}</span>
        </button>`
      ),
    ].join("");

    bar.querySelectorAll(".cluster-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        const cid = btn.dataset.cid || "";
        selectCluster(curC === cid && cid !== "" ? "" : cid);
      });
    });
  }

  function selectCluster(clusterId) {
    state.activeClusterFilter = clusterId || "";
    state.selectedDotId = null;
    const slice = getFilteredGraphSlice();
    renderGraphClusterBar(slice.nodes);
    renderGraphInspector();
    if (state.activeClusterFilter) {
      graphEngine.focusCluster(state.activeClusterFilter);
    } else {
      graphEngine.fitToView();
    }
  }

  async function loadGraph(shouldFit = false) {
    const data = await api("/api/graph");
    state.graphData = data;
    $("#dotsCountBadge").textContent = String((data.nodes || []).length);
    if (data.graph_sync) {
      renderGraphSyncPill(data.graph_sync);
    }
    applyGraphDayFilter(state.graphDayFilter || "all", shouldFit);
  }

  function renderGraphTagBar(tags, visibleCount = null) {
    const bar = $("#graphTagBar");
    const totalCount = visibleCount !== null ? visibleCount : (state.graphData.nodes || []).length;
    const pills = [
      `<button class="pill ${state.activeTagFilter === "" ? "active" : ""}" data-tag="">Tüm Kavramlar (${totalCount})</button>`,
      ...tags.slice(0, 12).map(
        (t) =>
          `<button class="pill ${state.activeTagFilter === t.tag ? "active" : ""}" data-tag="${esc(t.tag)}">#${esc(t.tag)} (${t.count})</button>`
      ),
    ];
    bar.innerHTML = pills.join("");
    bar.querySelectorAll(".pill").forEach((p) => {
      p.addEventListener("click", () => {
        state.activeTagFilter = p.dataset.tag;
        renderGraphTagBar(tags, totalCount);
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
    const slice = getFilteredGraphSlice();
    const nodes = slice.nodes || [];
    const links = slice.links || [];
    const dayFilterActive = state.graphDayFilter && state.graphDayFilter !== "all";
    const dayFilterBadge = dayFilterActive
      ? ` <span class="mini-pill" style="margin-left:4px;color:#7dd3fc;border:1px solid rgba(56,189,248,0.35);">${esc(formatGraphDayFilterLabel(state.graphDayFilter))}</span>`
      : "";

    if (!state.selectedDotId) {
      const visible = nodes
        .filter((n) => {
          if (state.activeClusterFilter && (n.cluster_id || "general") !== state.activeClusterFilter) return false;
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
      const activeClusterSample = state.activeClusterFilter
        ? nodes.find((n) => (n.cluster_id || "general") === state.activeClusterFilter)
        : null;

      const clusterFocusBanner = activeClusterSample
        ? `
          <div class="cluster-focus-card" style="border-color:${hexToRgba(activeClusterSample.cluster_color || "#0a84ff", 0.48)};">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <div style="display:flex;align-items:center;gap:7px;">
                <span class="cluster-pill-dot" style="background:${esc(activeClusterSample.cluster_color || "#0a84ff")};width:10px;height:10px;"></span>
                <strong style="font-size:14px;color:#fff;">${esc(activeClusterSample.cluster_label)}</strong>
              </div>
              <button type="button" class="btn btn-sm btn-ghost" id="exitClusterFocusBtn">Tüm Kümeler ✕</button>
            </div>
            <div class="muted small" style="margin-top:4px;">
              ${visible.length} kavram · Toplam ${fmtDuration(totalSecAll)} bilgi birikimi
            </div>
            <button type="button" class="btn btn-sm btn-primary-outline" id="askClusterAiBtn" style="margin-top:8px;width:100%;">
              ✨ "${esc(activeClusterSample.cluster_label)}" Kümesini AI'a Sor
            </button>
          </div>`
        : "";

      panel.innerHTML = `
        ${clusterFocusBanner}
        <div class="card-header" style="margin-bottom:4px;">
          <div>
            <h2 style="display:flex;align-items:center;flex-wrap:wrap;gap:4px;">Second Brain (${visible.length} Kavram)${dayFilterBadge}</h2>
            <p class="muted small">
              ${totalSecAll > 0 ? `Toplam ${fmtDuration(totalSecAll)} bilgi tüketimi · ` : ""}${dayFilterActive ? "Seçili gün filtresindeki kavramlar." : "Tükettikçe otomatik büyür. Detay ve tüketim logları için bir Dot seç."}
            </p>
          </div>
        </div>
        ${
          visible.length === 0
            ? `<div class="muted small" style="padding:14px 0;line-height:1.6;">
                 ${
                   dayFilterActive
                     ? `<strong>${esc(formatGraphDayFilterLabel(state.graphDayFilter))}</strong> için kayıtlı kavram bulunamadı. Başka bir gün seçebilir veya <em>Tüm Günler</em>'e dönebilirsin.`
                     : "İkinci Beyin arka planda son 14 günün bilgi içerikli tüketimlerini otomatik tarayıp haritalıyor. Birkaç saniye içinde kavram düğümleri burada belirecek."
                 }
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
      panel.querySelector("#exitClusterFocusBtn")?.addEventListener("click", () => {
        selectCluster("");
      });
      panel.querySelector("#askClusterAiBtn")?.addEventListener("click", () => {
        const lbl = activeClusterSample?.cluster_label || "bu küme";
        openChatDrawer({
          scope: "graph",
          clusterId: state.activeClusterFilter,
          prefill: `"${lbl}" kümesinde son günlerde neler öğrenmişim, temel kavramları özetle.`,
        });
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

  // ---------- #8: Unified Lucid AI Assistant Drawer ----------
  let _chatScope = "all";

  function openChatDrawer({ scope = "all", clusterId = "", prefill = "" } = {}) {
    _chatScope = scope || "all";
    state.chatClusterId = clusterId || "";
    const drawer = $("#lucidChatDrawer");
    if (!drawer) return;
    drawer.classList.remove("hidden");
    const sub = $("#chatContextSubtitle");
    if (sub) {
      if (state.chatClusterId) {
        const sample = (state.graphData.nodes || []).find((n) => n.cluster_id === state.chatClusterId);
        sub.textContent = `Odak bağlamı: ${sample?.cluster_label || state.chatClusterId} kümesi + tüm verilerin`;
      } else {
        sub.textContent = "Zaman çizelgen, haftalık içgörülerin ve İkinci Beynin tek yerde";
      }
    }
    const inp = $("#lucidChatInput");
    if (inp) {
      if (prefill) {
        sendChatMessage(prefill);
      } else {
        setTimeout(() => inp.focus(), 60);
      }
    }
  }

  function closeChatDrawer() {
    $("#lucidChatDrawer")?.classList.add("hidden");
  }

  function formatChatRichText(text) {
    return esc(text)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\n/g, "<br>");
  }

  function appendChatBubble(role, text, citedDots = [], modelLabel = "") {
    const box = $("#chatMessages");
    if (!box) return null;
    const div = document.createElement("div");
    div.className = `chat-msg ${role}`;

    const citedHtml =
      citedDots && citedDots.length > 0
        ? `<div class="chat-cited-dots">${citedDots
            .map(
              (d) =>
                `<button type="button" class="chat-dot-pill" data-did="${d.id}" style="border-color:${hexToRgba(d.cluster_color || "#0a84ff", 0.55)};">
                   <span class="cluster-pill-dot" style="background:${esc(d.cluster_color || "#0a84ff")};"></span>
                   <span>${esc(d.title)}</span>
                 </button>`
            )
            .join("")}</div>`
        : "";
    const metaHtml = modelLabel ? `<div class="chat-model-tag">${esc(modelLabel)}</div>` : "";
    div.innerHTML = `<div class="chat-bubble">${formatChatRichText(text)}${citedHtml}${metaHtml}</div>`;
    box.appendChild(div);

    div.querySelectorAll(".chat-dot-pill").forEach((pill) => {
      pill.addEventListener("click", async () => {
        const did = Number(pill.dataset.did);
        if (!did) return;
        state.graphDayFilter = "all";
        state.activeClusterFilter = "";
        if (state.currentView !== "graph") {
          switchView("graph");
          await loadGraph(false);
        } else {
          applyGraphDayFilter("all", false);
        }
        setTimeout(() => selectDot(did, true), 120);
      });
    });

    box.scrollTop = box.scrollHeight;
    return div;
  }

  async function sendChatMessage(question) {
    const q = String(question || "").trim();
    if (!q) return;
    appendChatBubble("user", q);
    const sendBtn = $("#lucidChatSendBtn");
    const inp = $("#lucidChatInput");
    if (sendBtn) sendBtn.disabled = true;
    if (inp) inp.disabled = true;

    const thinking = appendChatBubble("assistant", "Verilerin taranıyor ve cevap hazırlanıyor...");
    try {
      const res = await api("/api/ai/chat", {
        method: "POST",
        body: JSON.stringify({
          question: q,
          history: state.chatHistory.slice(-6),
          scope: _chatScope,
          cluster_id: state.chatClusterId || "",
        }),
      });
      thinking?.remove();
      const ans = res.answer || "Cevap alınamadı.";
      appendChatBubble("assistant", ans, res.cited_dots || [], res.model || "");
      state.chatHistory.push({ role: "user", content: q });
      state.chatHistory.push({ role: "assistant", content: ans });
      if (state.chatHistory.length > 16) state.chatHistory = state.chatHistory.slice(-16);
    } catch (err) {
      thinking?.remove();
      appendChatBubble("assistant", `⚠ Hata: ${err.message}`);
    } finally {
      if (sendBtn) sendBtn.disabled = false;
      if (inp) {
        inp.disabled = false;
        inp.focus();
      }
    }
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

    // Graph search, day filter, fit-to-view & quiet automatic background sync trigger
    $("#graphSearchInput")?.addEventListener("input", (e) => {
      state.graphSearch = e.target.value.trim();
      renderGraphInspector();
    });
    $$("#graphDayPresets .pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        applyGraphDayFilter(btn.dataset.gday || "all", true);
      });
    });
    $("#graphDaySelect")?.addEventListener("change", (e) => {
      applyGraphDayFilter(e.target.value || "all", true);
    });
    $("#graphPrevDayBtn")?.addEventListener("click", () => {
      const days = state.graphAvailableDays || [];
      if (days.length === 0) return;
      const cur = state.graphDayFilter || "all";
      if (!cur.startsWith("day:")) {
        applyGraphDayFilter(`day:${days[0]}`, true);
        return;
      }
      const idx = days.indexOf(cur.slice(4));
      if (idx >= 0 && idx + 1 < days.length) {
        applyGraphDayFilter(`day:${days[idx + 1]}`, true);
      }
    });
    $("#graphNextDayBtn")?.addEventListener("click", () => {
      const days = state.graphAvailableDays || [];
      const cur = state.graphDayFilter || "all";
      if (!cur.startsWith("day:")) return;
      const idx = days.indexOf(cur.slice(4));
      if (idx > 0) {
        applyGraphDayFilter(`day:${days[idx - 1]}`, true);
      }
    });
    $("#resetGraphBtn")?.addEventListener("click", () => graphEngine.fitToView());
    $("#toggleGraphPhysicsBtn")?.addEventListener("click", () => {
      $("#graphPhysicsPanel")?.classList.toggle("hidden");
    });
    $("#closeGraphPhysicsBtn")?.addEventListener("click", () => {
      $("#graphPhysicsPanel")?.classList.add("hidden");
    });

    const wirePhysicsSlider = (sliderId, valId, key) => {
      const el = $(sliderId);
      const valEl = $(valId);
      if (!el) return;
      el.addEventListener("input", () => {
        const v = Number(el.value);
        if (valEl) valEl.textContent = String(v);
        graphEngine.setPhysics({ [key]: v });
      });
    };
    wirePhysicsSlider("#gpClusterSep", "#gpClusterVal", "clusterSep");
    wirePhysicsSlider("#gpRepelForce", "#gpRepelVal", "repelForce");
    wirePhysicsSlider("#gpLinkForce", "#gpLinkForceVal", "linkForce");
    wirePhysicsSlider("#gpLinkDist", "#gpLinkDistVal", "linkDist");
    wirePhysicsSlider("#gpCenterForce", "#gpCenterVal", "centerForce");

    $("#gpAiOnlyLinks")?.addEventListener("change", (e) => {
      graphEngine.setPhysics({ aiOnlyLinks: Boolean(e.target.checked) });
    });
    $("#gpShowClusterTitles")?.addEventListener("change", (e) => {
      graphEngine.setPhysics({ showClusterTitles: Boolean(e.target.checked) });
    });
    $("#gpShowAllLabels")?.addEventListener("change", (e) => {
      graphEngine.setPhysics({ showAllLabels: Boolean(e.target.checked) });
    });
    $("#gpResetDefaultsBtn")?.addEventListener("click", () => {
      const d = graphEngine.resetPhysics();
      const setPair = (sid, vid, v) => {
        if ($(sid)) $(sid).value = String(v);
        if ($(vid)) $(vid).textContent = String(v);
      };
      setPair("#gpClusterSep", "#gpClusterVal", d.clusterSep);
      setPair("#gpRepelForce", "#gpRepelVal", d.repelForce);
      setPair("#gpLinkForce", "#gpLinkForceVal", d.linkForce);
      setPair("#gpLinkDist", "#gpLinkDistVal", d.linkDist);
      setPair("#gpCenterForce", "#gpCenterVal", d.centerForce);
      if ($("#gpAiOnlyLinks")) $("#gpAiOnlyLinks").checked = d.aiOnlyLinks;
      if ($("#gpShowClusterTitles")) $("#gpShowClusterTitles").checked = d.showClusterTitles;
      if ($("#gpShowAllLabels")) $("#gpShowAllLabels").checked = d.showAllLabels;
      setTimeout(() => graphEngine.fitToView(), 220);
    });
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

    $$("#newTaskPlatforms .plat-chip").forEach((chip) => {
      chip.addEventListener("click", () => chip.classList.toggle("active"));
    });

    $("#syncBottleToTasksBtn")?.addEventListener("click", () => {
      const mins = Number($("#syncBottleToTasksBtn")?.dataset.mins || 0);
      if (mins >= 30) saveBottleTarget(mins);
    });

    $("#addTaskForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const titleInput = $("#newTaskTitle");
      const title = (titleInput?.value || "").trim();
      if (!title) return;
      const platforms = $$("#newTaskPlatforms .plat-chip.active").map((c) => c.dataset.plat);
      try {
        await api("/api/tasks", {
          method: "POST",
          body: JSON.stringify({
            day: state.selectedDay,
            title,
            category: $("#newTaskCategory")?.value || "study",
            target_minutes: Number($("#newTaskMinutes")?.value || 60),
            platforms,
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

    // Odak Kalkanı (Focus Shield) & Parking Lot controls
    $("#addParkingForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const inp = $("#newParkingInput");
      const text = (inp?.value || "").trim();
      if (!text) return;
      try {
        await api("/api/parking-lot", {
          method: "POST",
          body: JSON.stringify({ day: state.selectedDay, text }),
        });
        inp.value = "";
        showToast("📌 Sonraya park edildi — şimdi odaklanmaya devam!");
        await loadPlan(state.selectedDay);
      } catch (err) {
        showToast(err.message);
      }
    });

    $("#shieldEnabledToggle")?.addEventListener("change", async (e) => {
      const enabled = Boolean(e.target.checked);
      try {
        const res = await api("/api/shield", {
          method: "PUT",
          body: JSON.stringify({ enabled }),
        });
        state.shieldData = res.shield;
        renderShieldCard(res.shield);
        showToast(enabled ? "🛡️ Odak Kalkanı açıldı" : "Odak Kalkanı duraklatıldı");
      } catch (err) {
        showToast(err.message);
      }
    });

    $("#shieldSmartYtToggle")?.addEventListener("change", async (e) => {
      const smart_yt_study = Boolean(e.target.checked);
      try {
        const res = await api("/api/shield", {
          method: "PUT",
          body: JSON.stringify({ smart_yt_study }),
        });
        state.shieldData = res.shield;
        renderShieldCard(res.shield);
        showToast(smart_yt_study ? "🎓 YouTube ders videoları otomatik serbest" : "YouTube tamamen engelli");
      } catch (err) {
        showToast(err.message);
      }
    });

    $("#shieldBedtimeToggle")?.addEventListener("change", async (e) => {
      const bedtime_enabled = Boolean(e.target.checked);
      try {
        const res = await api("/api/shield", {
          method: "PUT",
          body: JSON.stringify({ bedtime_enabled }),
        });
        state.shieldData = res.shield;
        renderShieldCard(res.shield);
        showToast(bedtime_enabled ? "🌙 Uyku Kalkanı açıldı" : "Uyku Kalkanı kapatıldı");
      } catch (err) {
        showToast(err.message);
      }
    });

    $("#shieldBedtimeStartSelect")?.addEventListener("change", async (e) => {
      const bedtime_start = e.target.value;
      try {
        const res = await api("/api/shield", {
          method: "PUT",
          body: JSON.stringify({ bedtime_start }),
        });
        state.shieldData = res.shield;
        renderShieldCard(res.shield);
        showToast(`🌙 Uyku Kalkanı ${bedtime_start}'den sonra devreye girecek`);
      } catch (err) {
        showToast(err.message);
      }
    });

    $("#addShieldDomainForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const inp = $("#newShieldDomainInput");
      const raw = (inp?.value || "").trim().toLowerCase();
      if (!raw) return;
      const clean = raw.replace(/^https?:\/\//, "").split("/")[0].replace(/^www\./, "");
      if (!clean || !clean.includes(".")) {
        showToast("Geçerli bir site adı gir (ör. tiktok.com)");
        return;
      }
      const next = Array.from(new Set([...(state.shieldData?.blocked_domains || []), clean]));
      try {
        const res = await api("/api/shield", {
          method: "PUT",
          body: JSON.stringify({ blocked_domains: next }),
        });
        inp.value = "";
        state.shieldData = res.shield;
        renderShieldCard(res.shield);
        showToast(`${clean} Odak Kalkanına eklendi 🛡️`);
      } catch (err) {
        showToast(err.message);
      }
    });

    // #11: Mac Desktop App Blocker controls
    $("#shieldAppBlockerToggle")?.addEventListener("change", async (e) => {
      const app_blocker_enabled = Boolean(e.target.checked);
      try {
        const res = await api("/api/shield", {
          method: "PUT",
          body: JSON.stringify({ app_blocker_enabled }),
        });
        state.shieldData = res.shield;
        renderShieldCard(res.shield);
        showToast(app_blocker_enabled ? "💻 Mac Uygulama Kalkanı açıldı" : "Mac Uygulama Kalkanı kapatıldı");
      } catch (err) {
        showToast(err.message);
      }
    });

    $("#addShieldAppForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const inp = $("#newShieldAppInput");
      const name = (inp?.value || "").trim();
      if (!name) return;
      const next = Array.from(new Set([...(state.shieldData?.blocked_apps || []), name]));
      try {
        const res = await api("/api/shield", {
          method: "PUT",
          body: JSON.stringify({ blocked_apps: next }),
        });
        inp.value = "";
        state.shieldData = res.shield;
        renderShieldCard(res.shield);
        showToast(`💻 ${name} uygulama kalkanına eklendi`);
      } catch (err) {
        showToast(err.message);
      }
    });

    $("#loadRunningAppsBtn")?.addEventListener("click", async () => {
      const btn = $("#loadRunningAppsBtn");
      const box = $("#shieldRunningAppSuggestions");
      if (!box) return;
      btn.disabled = true;
      btn.textContent = "Taranıyor...";
      try {
        const res = await api("/api/shield/running-apps");
        const blockedLow = new Set((state.shieldData?.blocked_apps || []).map((a) => a.toLowerCase()));
        const avail = (res.apps || []).filter((a) => !blockedLow.has(a.toLowerCase()));
        if (avail.length === 0) {
          box.innerHTML = `<span class="muted small">Eklenebilecek yeni açık uygulama bulunamadı.</span>`;
        } else {
          box.innerHTML = avail
            .map(
              (a) =>
                `<button type="button" class="pill running-app-pick" data-app="${esc(a)}">+ ${esc(a)}</button>`
            )
            .join("");
          box.querySelectorAll(".running-app-pick").forEach((pick) => {
            pick.addEventListener("click", async () => {
              const appName = pick.dataset.app;
              const next = Array.from(new Set([...(state.shieldData?.blocked_apps || []), appName]));
              const upd = await api("/api/shield", {
                method: "PUT",
                body: JSON.stringify({ blocked_apps: next }),
              });
              state.shieldData = upd.shield;
              renderShieldCard(upd.shield);
              pick.remove();
              showToast(`💻 ${appName} uygulama kalkanına eklendi`);
            });
          });
        }
      } catch (err) {
        showToast(err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = "🔍 Açık Uygulamaları Göster";
      }
    });

    // #8: Unified Lucid AI Chatbot Drawer (Second Brain + Insights + Timeline)
    $("#openChatBtn")?.addEventListener("click", () => {
      openChatDrawer({ scope: state.currentView === "graph" ? "graph" : "all", clusterId: state.activeClusterFilter || "" });
    });
    $("#askTrendsAiBtn")?.addEventListener("click", () => {
      openChatDrawer({
        scope: "timeline",
        clusterId: "",
        prefill: "Bu haftaki odak trendlerimi ve en çok nerede zaman kaybettiğimi analiz edip 2 somut öneri ver.",
      });
    });
    $("#askBrainBtn")?.addEventListener("click", () => {
      openChatDrawer({ scope: "graph", clusterId: state.activeClusterFilter || "" });
    });
    $("#closeChatBtn")?.addEventListener("click", closeChatDrawer);
    $("#clearChatBtn")?.addEventListener("click", () => {
      state.chatHistory = [];
      const box = $("#chatMessages");
      if (box) {
        box.innerHTML = `
          <div class="chat-msg assistant">
            <div class="chat-bubble">Sohbet temizlendi. Zaman çizelgen, haftalık içgörülerin veya İkinci Beynin hakkında istediğin soruyu sorabilirsin!</div>
          </div>`;
      }
    });
    $$("#chatSuggestions .chat-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        const q = chip.dataset.q || "";
        if (q) sendChatMessage(q);
      });
    });
    $("#lucidChatForm")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const inp = $("#lucidChatInput");
      const q = (inp?.value || "").trim();
      if (!q) return;
      inp.value = "";
      sendChatMessage(q);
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
    if (window.location.hash === "#plan") {
      switchView("plan");
    } else if (window.location.hash === "#graph") {
      switchView("graph");
    }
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
