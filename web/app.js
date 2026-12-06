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
    if (viewName === "graph") {
      loadGraph().then(() => {
        graphEngine.resize();
        graphEngine.start();
      });
    } else if (viewName === "settings") {
      loadSettings();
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

      $("#dotsCountBadge").textContent = String(st.dots_count ?? 0);
      $("#demoBanner").classList.toggle("hidden", !st.has_demo_data);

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
    renderRecallView(data);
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

    const PX_PER_HOUR = 54;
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

  function renderTimelineView(data) {
    const s = data.summary || {};

    // Pending recall badge
    const badge = $("#recallBadge");
    if (s.pending_recall_count > 0) {
      badge.textContent = String(s.pending_recall_count);
      badge.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
    }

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

    $("#storyNarrative").textContent = story.narrative || "Bu gün için henüz kayıtlı aktivite yok.";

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

    // Content-first Attention Topics cards ("Neye ne kadar vakit harcadın?")
    const topics = story.attention_topics || [];
    const topicsEl = $("#attentionTopicsList");
    const maxTopicSec = Math.max(60, ...topics.map((t) => t.seconds || 0));
    if (topics.length === 0) {
      topicsEl.innerHTML = `<div class="muted small">Gün içinde aktivite biriktikçe burada içerik bazlı konu özetleri görünecek.</div>`;
    } else {
      topicsEl.innerHTML = topics
        .map((t, idx) => {
          const w = Math.max(6, Math.round(((t.seconds || 0) / maxTopicSec) * 100));
          return `
            <div class="attention-card" data-tidx="${idx}" title="Zaman çizelgesinde detayını aç">
              <div class="attention-card-top">
                <div class="attention-title-wrap">
                  <span class="attention-icon">${esc(t.icon || "•")}</span>
                  <div style="min-width:0;">
                    <div class="attention-title">${esc(t.title)}</div>
                    ${t.detail ? `<div class="attention-detail" title="${esc(t.detail)}">${esc(t.detail)}</div>` : ""}
                  </div>
                </div>
                <span class="attention-dur">${fmtDuration(t.seconds)}</span>
              </div>
              <div class="attention-bar-track">
                <div class="attention-bar-fill" style="width:${w}%;background:${esc(t.color || "#60a5fa")}"></div>
              </div>
            </div>`;
        })
        .join("");

      topicsEl.querySelectorAll(".attention-card").forEach((card) => {
        card.addEventListener("click", () => {
          const t = topics[Number(card.dataset.tidx)];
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
        });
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
    $("#reflectionTextarea").value = data.reflection?.reflection || "";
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

  // ---------- Recall Ritual View ----------
  function renderRecallView(data) {
    const wrap = $("#recallCards");
    const candidates = data.recall_candidates || [];

    if (candidates.length === 0) {
      wrap.innerHTML = `
        <div class="card" style="text-align:center;padding:36px;">
          <p style="font-size:15px;font-weight:600;margin-bottom:6px;">Bugün için süzülmüş içerik henüz yok</p>
          <p class="muted small">Gün içinde 1-2 dakikadan uzun okuduğun/izlediğin içerikler burada Active Recall kartına dönüşecek.</p>
        </div>`;
      return;
    }

    wrap.innerHTML = candidates
      .map((c, idx) => {
        const isPromoted = c.status === "promoted";
        const isDismissed = c.status === "dismissed";
        const typeLabel = TYPE_LABELS[c.source_type] || "İçerik";
        const relatedHtml = (c.related_dots || []).length
          ? `<div class="related-chips">
               <span>İlgili mevcut Dot'lar:</span>
               ${c.related_dots
                 .map(
                   (rd) => `
                 <label class="related-check">
                   <input type="checkbox" class="rel-dot-cb" value="${rd.id}" checked />
                   <span>${esc(rd.title)}</span>
                 </label>`
                 )
                 .join("")}
             </div>`
          : "";

        return `
          <div class="recall-card ${isPromoted ? "promoted" : ""} ${isDismissed ? "dismissed" : ""}" data-cidx="${idx}">
            <div class="recall-top">
              <div style="display:flex;gap:12px;align-items:flex-start;min-width:0;">
                ${c.thumbnail_url ? `<img class="recall-thumb" src="${esc(c.thumbnail_url)}" alt="" loading="lazy" />` : ""}
                <div style="min-width:0;">
                  <div class="recall-title">${esc(c.title)}</div>
                  <div class="recall-meta">
                    <span class="type-badge ${esc(c.source_type)}">${esc(typeLabel)}</span>
                    <span>${esc(c.first_seen)} · ${c.duration_min} dk</span>
                    <span>${esc(c.domain || c.app_name)}</span>
                    ${c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener" style="color:#93c5fd;">Kaynağa git ↗</a>` : ""}
                  </div>
                </div>
              </div>
              ${isPromoted ? `<span class="mini-pill emerald">✓ Dot Eklendi</span>` : ""}
              ${isDismissed ? `<span class="mini-pill">Elendi</span>` : ""}
            </div>

            ${
              !isPromoted && !isDismissed
                ? `
              <div class="recall-prompt">💭 ${esc(c.recall_prompt)}</div>
              <textarea class="textarea recall-note-input" rows="2" placeholder="Aklında kalan tek cümleyi yaz (boş da bırakabilirsin)..."></textarea>
              <div class="form-grid">
                <input type="text" class="input recall-tags-input" value="${esc((c.suggested_tags || []).join(", "))}" placeholder="Etiketler (virgülle)" />
                <div class="recall-actions" style="justify-content:flex-end;">
                  <button class="btn btn-sm btn-ghost dismiss-recall-btn">Gürültü — Ele</button>
                  <button class="btn btn-sm btn-emerald promote-recall-btn">● Dot Olarak Kaydet</button>
                </div>
              </div>
              ${relatedHtml}
            `
                : ""
            }
          </div>`;
      })
      .join("");

    wrap.querySelectorAll(".recall-card").forEach((card) => {
      const c = candidates[Number(card.dataset.cidx)];
      const promoteBtn = card.querySelector(".promote-recall-btn");
      const dismissBtn = card.querySelector(".dismiss-recall-btn");

      if (promoteBtn) {
        promoteBtn.addEventListener("click", async () => {
          const recallNote = card.querySelector(".recall-note-input")?.value || "";
          const tags = card.querySelector(".recall-tags-input")?.value || "";
          const linkedIds = Array.from(card.querySelectorAll(".rel-dot-cb:checked")).map((cb) => Number(cb.value));

          try {
            await api("/api/dots", {
              method: "POST",
              body: JSON.stringify({
                title: c.title,
                recall_note: recallNote,
                summary: `${c.domain || c.app_name} üzerinden ${c.duration_min} dk incelendi (${c.first_seen}).`,
                source_url: c.url,
                source_app: c.app_name,
                source_type: c.source_type,
                tags,
                day: state.selectedDay,
                duration_seconds: c.duration_seconds,
                candidate_key: c.candidate_key,
                linked_dot_ids: linkedIds,
              }),
            });
            showToast("Dot Second Brain'e eklendi!");
            await Promise.all([loadDay(state.selectedDay), pollStatus()]);
          } catch (err) {
            showToast(err.message);
          }
        });
      }

      if (dismissBtn) {
        dismissBtn.addEventListener("click", async () => {
          try {
            await api("/api/recall/dismiss", {
              method: "POST",
              body: JSON.stringify({ day: state.selectedDay, candidate_key: c.candidate_key }),
            });
            showToast("Gürültü olarak elendi");
            await loadDay(state.selectedDay);
          } catch (err) {
            showToast(err.message);
          }
        });
      }
    });
  }

  // ---------- Interactive Force-Directed Dot Graph ----------
  const graphEngine = (() => {
    let canvas, ctx;
    let width = 800, height = 560;
    let nodes = [];
    let links = [];
    let rafId = null;

    // Camera transform
    let camX = 0, camY = 0, zoom = 1;
    let hoveredId = null;
    let draggingNode = null;
    let isPanning = false;
    let panStartX = 0, panStartY = 0;
    let dragMoved = false;

    function init() {
      canvas = $("#dotGraphCanvas");
      ctx = canvas.getContext("2d");

      window.addEventListener("resize", resize);

      canvas.addEventListener("mousedown", onMouseDown);
      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onMouseUp);
      canvas.addEventListener("wheel", onWheel, { passive: false });
    }

    function resize() {
      if (!canvas) return;
      const wrap = $("#canvasWrap");
      if (!wrap) return;
      const rect = wrap.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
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

      nodes = rawNodes.map((n, i) => {
        const prev = oldPos.get(n.id);
        const angle = (i / Math.max(1, rawNodes.length)) * Math.PI * 2;
        const r = 110 + (i % 3) * 45;
        return {
          ...n,
          x: prev ? prev.x : Math.cos(angle) * r,
          y: prev ? prev.y : Math.sin(angle) * r,
          vx: prev ? prev.vx : 0,
          vy: prev ? prev.vy : 0,
          degree: degree.get(n.id) || 0,
          radius: 7 + Math.min(8, (degree.get(n.id) || 0) * 1.6),
        };
      });

      const nodeMap = new Map(nodes.map((n) => [n.id, n]));
      links = rawLinks
        .filter((l) => nodeMap.has(l.source) && nodeMap.has(l.target))
        .map((l) => ({ ...l, sNode: nodeMap.get(l.source), tNode: nodeMap.get(l.target) }));
    }

    function nodeMatchesFilter(n) {
      if (state.activeTagFilter && !(n.tags || []).includes(state.activeTagFilter)) {
        return false;
      }
      if (state.graphSearch) {
        const q = state.graphSearch.toLowerCase();
        const hay = `${n.title} ${n.recall_note} ${n.summary} ${(n.tags || []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }

    function tick() {
      const N = nodes.length;
      // Repulsion
      for (let i = 0; i < N; i++) {
        for (let j = i + 1; j < N; j++) {
          const a = nodes[i];
          const b = nodes[j];
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let dist2 = dx * dx + dy * dy + 0.01;
          let dist = Math.sqrt(dist2);
          const force = 2600 / dist2;
          const fx = (dx / dist) * force;
          const fy = (dy / dist) * force;
          if (draggingNode !== a) { a.vx -= fx; a.vy -= fy; }
          if (draggingNode !== b) { b.vx += fx; b.vy += fy; }
        }
      }

      // Spring attraction on links
      for (const l of links) {
        const a = l.sNode;
        const b = l.tNode;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const targetDist = l.type === "manual" ? 115 : 145;
        const force = (dist - targetDist) * 0.014;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        if (draggingNode !== a) { a.vx += fx; a.vy += fy; }
        if (draggingNode !== b) { b.vx -= fx; b.vy -= fy; }
      }

      // Gentle gravity toward center + damping
      for (const n of nodes) {
        if (draggingNode === n) continue;
        n.vx += -n.x * 0.004;
        n.vy += -n.y * 0.004;
        n.vx *= 0.86;
        n.vy *= 0.86;
        n.x += n.vx;
        n.y += n.vy;
      }
    }

    function draw() {
      if (!ctx) return;
      ctx.clearRect(0, 0, width, height);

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

      // Draw links
      for (const l of links) {
        const a = l.sNode;
        const b = l.tNode;
        const bothMatch = nodeMatchesFilter(a) && nodeMatchesFilter(b);
        const isHighlighted = focusId && (l.source === focusId || l.target === focusId);

        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        if (isHighlighted) {
          ctx.strokeStyle = l.type === "manual" ? "rgba(124, 140, 255, 0.85)" : "rgba(148, 163, 184, 0.55)";
          ctx.lineWidth = l.type === "manual" ? 2.1 : 1.4;
        } else {
          ctx.strokeStyle = bothMatch ? "rgba(148, 163, 184, 0.18)" : "rgba(148, 163, 184, 0.05)";
          ctx.lineWidth = 1;
        }
        ctx.stroke();
      }

      // Draw nodes
      for (const n of nodes) {
        const matches = nodeMatchesFilter(n);
        const isSelected = n.id === state.selectedDotId;
        const isHovered = n.id === hoveredId;
        const isDimmed = !matches || (focusId && !connectedSet.has(n.id));

        const baseColor = TYPE_COLORS[n.source_type] || "#7c8cff";
        ctx.globalAlpha = isDimmed ? 0.2 : 1;

        // Glow for selected/hovered
        if (isSelected || isHovered) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, n.radius + 7, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(124, 140, 255, 0.22)";
          ctx.fill();
        }

        ctx.beginPath();
        ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
        ctx.fillStyle = baseColor;
        ctx.fill();

        if (isSelected) {
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 2;
          ctx.stroke();
        }

        // Label
        ctx.font = `${isSelected || isHovered ? "600 12px" : "500 11px"} -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.fillStyle = isSelected || isHovered ? "#ffffff" : "#cbd5e1";
        ctx.textAlign = "center";
        const shortLabel = n.title.length > 30 ? n.title.slice(0, 28) + "…" : n.title;
        ctx.fillText(shortLabel, n.x, n.y + n.radius + 14);
        ctx.globalAlpha = 1;
      }

      ctx.restore();
    }

    function loop() {
      if (state.currentView !== "graph") {
        rafId = null;
        return;
      }
      tick();
      draw();
      rafId = requestAnimationFrame(loop);
    }

    function start() {
      if (!rafId) rafId = requestAnimationFrame(loop);
    }

    function resetCamera() {
      camX = 0;
      camY = 0;
      zoom = 1;
    }

    function hitTest(mx, my) {
      const w = screenToWorld(mx, my);
      for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i];
        const dx = w.x - n.x;
        const dy = w.y - n.y;
        if (dx * dx + dy * dy <= (n.radius + 7) * (n.radius + 7)) {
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
      if (hit) {
        draggingNode = hit;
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
        selectDot(draggingNode.id);
      } else if (isPanning && !dragMoved && e.target === canvas) {
        selectDot(null);
      }
      draggingNode = null;
      isPanning = false;
    }

    function onWheel(e) {
      e.preventDefault();
      const delta = e.deltaY > 0 ? 0.9 : 1.1;
      zoom = Math.max(0.35, Math.min(2.6, zoom * delta));
    }

    return { init, resize, setData, start, resetCamera };
  })();

  async function loadGraph() {
    const data = await api("/api/graph");
    state.graphData = data;
    $("#dotsCountBadge").textContent = String((data.nodes || []).length);
    graphEngine.setData(data.nodes || [], data.links || []);
    renderGraphTagBar(data.tags || []);
    renderGraphInspector();
  }

  function renderGraphTagBar(tags) {
    const bar = $("#graphTagBar");
    const pills = [
      `<button class="pill ${state.activeTagFilter === "" ? "active" : ""}" data-tag="">Tüm Dot'lar (${state.graphData.nodes.length})</button>`,
      ...tags.slice(0, 10).map(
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

  function selectDot(dotId) {
    state.selectedDotId = dotId;
    renderGraphInspector();
  }

  function renderGraphInspector() {
    const panel = $("#graphInspector");
    const nodes = state.graphData.nodes || [];
    const links = state.graphData.links || [];

    if (!state.selectedDotId) {
      const visible = nodes.filter((n) => {
        if (state.activeTagFilter && !(n.tags || []).includes(state.activeTagFilter)) return false;
        if (state.graphSearch) {
          const q = state.graphSearch.toLowerCase();
          return `${n.title} ${n.recall_note} ${n.summary} ${(n.tags || []).join(" ")}`.toLowerCase().includes(q);
        }
        return true;
      });

      panel.innerHTML = `
        <div class="card-header" style="margin-bottom:4px;">
          <div>
            <h2>Second Brain (${visible.length} Dot)</h2>
            <p class="muted small">İncelemek için grafikte veya listede bir Dot seç.</p>
          </div>
        </div>
        ${
          visible.length === 0
            ? `<div class="muted small">Eşleşen Dot bulunamadı.</div>`
            : visible
                .map(
                  (d) => `
              <div class="dot-list-item" data-id="${d.id}">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                  <strong style="font-size:13.5px;">${esc(d.title)}</strong>
                  <span class="type-badge ${esc(d.source_type)}">${esc(TYPE_LABELS[d.source_type] || "Not")}</span>
                </div>
                ${d.recall_note ? `<div class="muted small" style="margin-top:4px;">${esc(d.recall_note.slice(0, 110))}</div>` : ""}
                <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:6px;">
                  ${(d.tags || []).map((t) => `<span class="tag-chip">#${esc(t)}</span>`).join("")}
                </div>
              </div>`
                )
                .join("")
        }`;

      panel.querySelectorAll(".dot-list-item").forEach((el) => {
        el.addEventListener("click", () => selectDot(Number(el.dataset.id)));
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

    panel.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <button class="btn btn-sm btn-ghost" id="backToDotListBtn">← Tüm Dot'lar</button>
        <span class="type-badge ${esc(dot.source_type)}">${esc(TYPE_LABELS[dot.source_type] || "Not")}</span>
      </div>

      <div>
        <h2 style="font-size:17px;line-height:1.3;">${esc(dot.title)}</h2>
        <div class="muted small" style="margin-top:4px;">
          ${esc(dot.day)}
          ${dot.source_url ? ` · <a href="${esc(dot.source_url)}" target="_blank" rel="noopener" style="color:#93c5fd;">Kaynağı aç ↗</a>` : ""}
        </div>
      </div>

      ${
        dot.recall_note
          ? `<div class="recall-callout"><strong>Active Recall Notum:</strong><br/>${esc(dot.recall_note)}</div>`
          : ""
      }

      <div class="form-group">
        <label>Active Recall Notunu Düzenle</label>
        <textarea id="editDotRecall" class="textarea" rows="3">${esc(dot.recall_note || "")}</textarea>
      </div>
      <div class="form-group">
        <label>Özet / Bağlam</label>
        <textarea id="editDotSummary" class="textarea" rows="2">${esc(dot.summary || "")}</textarea>
      </div>
      <div class="form-group">
        <label>Etiketler (virgülle)</label>
        <input id="editDotTags" class="input" value="${esc((dot.tags || []).join(", "))}" />
      </div>

      <div class="btn-group">
        <button class="btn btn-sm btn-primary" id="saveDotEditsBtn">Değişiklikleri Kaydet</button>
        <button class="btn btn-sm btn-danger-outline" id="deleteDotBtn">Dot'u Sil</button>
      </div>

      <div class="divider"></div>

      <div>
        <div class="card-label" style="margin-bottom:8px;">Bağlantılı Dot'lar (${connected.length})</div>
        <div class="mini-list">
          ${
            connected.length === 0
              ? `<div class="muted small">Henüz bağlantılı Dot yok.</div>`
              : connected
                  .map(
                    (c) => `
                <div class="mini-row" style="cursor:pointer;" data-jump="${c.dot.id}">
                  <div class="mini-row-title">● ${esc(c.dot.title)}</div>
                  <span class="mini-pill">${esc(c.type === "manual" ? "Manuel" : "Ortak Etiket")}</span>
                </div>`
                  )
                  .join("")
          }
        </div>
      </div>

      ${
        linkableOptions
          ? `
        <div style="display:flex;gap:6px;margin-top:6px;">
          <select id="linkTargetSelect" class="input" style="flex:1;">
            <option value="">Başka bir Dot ile bağla...</option>
            ${linkableOptions}
          </select>
          <button class="btn btn-sm btn-primary-outline" id="addManualLinkBtn">Bağla</button>
        </div>`
          : ""
      }
    `;

    $("#backToDotListBtn").addEventListener("click", () => selectDot(null));

    panel.querySelectorAll("[data-jump]").forEach((el) => {
      el.addEventListener("click", () => selectDot(Number(el.dataset.jump)));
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
        await loadGraph();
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
        await Promise.all([loadGraph(), pollStatus()]);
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
          await loadGraph();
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

    // Save Reflection
    $("#saveReflectionBtn").addEventListener("click", async () => {
      await api("/api/reflection", {
        method: "POST",
        body: JSON.stringify({ day: state.selectedDay, reflection: $("#reflectionTextarea").value }),
      });
      showToast("Gün sonu notu kaydedildi");
    });

    // Run AI Deep Analysis
    $("#runAiBtn").addEventListener("click", async () => {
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

    // Dot Modal
    $("#openQuickDotModalBtn").addEventListener("click", () => openDotModal());
    $("#graphAddDotBtn").addEventListener("click", () => openDotModal());
    $("#closeDotModalBtn").addEventListener("click", closeDotModal);
    $("#cancelDotModalBtn").addEventListener("click", closeDotModal);
    $("#dotModalBackdrop").addEventListener("click", closeDotModal);

    $("#dotModalForm").addEventListener("submit", async (e) => {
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
        if (state.currentView === "graph") await loadGraph();
      } catch (err) {
        showToast(err.message);
      }
    });

    // Graph search & reset
    $("#graphSearchInput").addEventListener("input", (e) => {
      state.graphSearch = e.target.value.trim();
      renderGraphInspector();
    });
    $("#resetGraphBtn").addEventListener("click", () => graphEngine.resetCamera());

    // Settings save
    $("#saveSettingsBtn").addEventListener("click", async () => {
      try {
        await api("/api/settings", {
          method: "PUT",
          body: JSON.stringify({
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
