// 회사 상세 옆 차트 — 엑셀 그림 스타일(가로:세로 8:6, 맑은 고딕, 격자 없음, 0에서 교차하는 가로축)
// 마우스를 올리면 도구모음: 그림 복사(클립보드 PNG) · PNG 저장 · 확대/이동.
// Plotly 는 처음 상세를 펼칠 때만 내려받는다.
(function () {
  const PLOTLY = "https://cdn.jsdelivr.net/npm/plotly.js-dist-min@3.1.0/plotly.min.js";
  let loading = null;
  const load = () => window.Plotly ? Promise.resolve() : (loading = loading || new Promise((ok, no) => {
    const s = document.createElement("script");
    s.src = PLOTLY; s.onload = ok; s.onerror = () => { loading = null; no(new Error("차트 라이브러리를 못 불러왔어요")); };
    document.head.appendChild(s);
  }));

  // 엑셀 견본 그림(폭 475px)에서 잰 치수 — 차트 폭에 맞춰 같은 배율 k 로 키우고 줄임
  const REF_W = 475;
  const REF = { font: 13.7, title: 16.5, titleY: 30, l: 60, r: 13, t: 62, b: 33, axis: 1, tick: 5, yStand: 3, xStand: 6, legItem: 42, unitY: 8 };
  const FONT = "'Malgun Gothic','맑은 고딕',sans-serif";
  const BAR = ["#2e75b6", "#a6a6a6"], LINE = ["#000000", "#c00000"], AXIS = "#868686";

  function niceAxis(lo, hi, target = 5) {
    if (lo === hi) { lo -= 1; hi += 1; }
    const raw = (hi - lo) / target, p = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 5, 10].map(m => m * p).find(s => s >= raw);
    return { step, min: Math.floor(lo / step + 1e-9) * step, max: Math.ceil(hi / step - 1e-9) * step };
  }
  function ticksOf(ax, unit) {
    const vals = [];
    for (let x = ax.min; x <= ax.max + ax.step * 1e-6; x += ax.step) vals.push(+x.toFixed(10));
    const d = ax.step < 1 ? (ax.step < 0.1 ? 2 : 1) : 0;
    const t = v => { v = Math.abs(v) < 1e-9 ? 0 : v;
      if (unit === "%") return v.toFixed(d) + "%";
      const s = Math.abs(v).toLocaleString("ko-KR", { minimumFractionDigits: d, maximumFractionDigits: d });
      return v < 0 ? `(${s})` : s; };
    return { tickmode: "array", tickvals: vals, ticktext: vals.map(t) };
  }

  const COPY_ICON = { width: 24, height: 24, path: "M8 2h14v14h-6v-2h4V4H10v4H8z M2 8h12v14H2z M4 10v10h8V10z" };
  function toast(msg) {
    let t = document.getElementById("toast");
    if (!t) { t = document.createElement("div"); t.id = "toast"; document.body.appendChild(t); }
    t.textContent = msg; t.classList.add("on");
    clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("on"), 1800);
  }
  async function copyChart(gd) {
    const opts = { format: "png", width: gd._fullLayout.width, height: gd._fullLayout.height, scale: 2 };
    try { // 클릭 직후 바로 write 해야 브라우저가 허용 (이미지는 Promise 로)
      const blob = Plotly.toImage(gd, opts).then(u => fetch(u)).then(r => r.blob());
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      toast("그림을 복사했어요. 엑셀·파워포인트에 붙여넣기 하세요");
    } catch (e) {
      Plotly.downloadImage(gd, { ...opts, filename: gd.dataset.fname || "chart" });
      toast("이 브라우저에선 복사가 막혀 있어 PNG로 저장했어요");
    }
  }

  // spec: { title, cats, unit('억원'|'%'), bars:[{name,y}], lines:[{name,y}], unit2, lines2:[{name,y}] (오른쪽 축), fname }
  function draw(el, spec) {
    const W = el.clientWidth || 320, H = W * 6 / 8, k = W / REF_W;
    const font = { family: FONT, size: REF.font * k, color: "#000000" };
    const n = spec.cats.length;
    const hv = u => u === "%" ? "%{y:.1f}%" : "%{y:,.0f}억";
    const traces = [
      ...(spec.bars || []).map((s, i) => ({ type: "bar", name: s.name, x: spec.cats, y: s.y,
        marker: { color: BAR[i] || BAR[0] }, hovertemplate: `${hv(spec.unit)}<extra>${s.name}</extra>` })),
      ...(spec.lines || []).map((s, i) => ({ type: "scatter", mode: "lines+markers", name: s.name, x: spec.cats, y: s.y,
        line: { color: LINE[i] || "#7f7f7f", width: (i ? 3 : 4.5) * k, shape: "spline", smoothing: 0.5 },
        marker: { size: 5 * k, color: LINE[i] || "#7f7f7f" }, connectgaps: false,
        hovertemplate: `${hv(spec.unit)}<extra>${s.name}</extra>` })),
      ...(spec.lines2 || []).map((s, i) => ({ type: "scatter", mode: "lines+markers", name: s.name, x: spec.cats, y: s.y, yaxis: "y2",
        line: { color: ["#c00000", "#000000"][i], width: 3 * k, shape: "spline", smoothing: 0.5 },
        marker: { size: 5 * k, color: ["#c00000", "#000000"][i] }, connectgaps: false,
        hovertemplate: `${hv(spec.unit2)}<extra>${s.name}</extra>` })),
    ];
    const ys = traces.filter(t => t.yaxis !== "y2").flatMap(t => t.y).filter(v => v != null && isFinite(v));
    const ys2 = traces.filter(t => t.yaxis === "y2").flatMap(t => t.y).filter(v => v != null && isFinite(v));
    if (!ys.length && !ys2.length) { el.className = "chart empty"; el.textContent = "데이터 없음"; return; }
    let lo = Math.min(...ys), hi = Math.max(...ys);
    if ((spec.bars || []).length || spec.unit !== "%") { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
    const ax = niceAxis(lo, hi);
    const ax2 = ys2.length ? niceAxis(Math.min(0, ...ys2), Math.max(0, ...ys2)) : null;
    const cross = ax.min < 0 && ax.max > 0 ? 0 : ax.min, atBottom = cross === ax.min;
    const axisStyle = { showline: true, linecolor: AXIS, linewidth: REF.axis * k, ticks: "outside", ticklen: REF.tick * k,
      tickwidth: REF.axis * k, tickcolor: AXIS, ticklabelstandoff: REF.yStand * k, showgrid: false, zeroline: false, automargin: false };
    const UNIT = { "억원": "(억원)" };
    // 연도 경계(1분기 앞)와 연도 라벨 위치(그 해 분기들 가운데) — cats 는 '2026Q3' 형식
    const bounds = [-0.5, ...spec.cats.map((c, i) => (i && c.endsWith("Q1") ? i - 0.5 : null)).filter(x => x != null), n - 0.5];
    const yrs = {};
    spec.cats.forEach((c, i) => (yrs[c.slice(2, 4)] = yrs[c.slice(2, 4)] || []).push(i));
    const years = Object.entries(yrs).map(([yy, is]) => [yy, (is[0] + is[is.length - 1]) / 2]);
    // 눈금 글자가 길면(예: 9,000,000) 여백을 넓혀 잘리지 않게 — 글자 폭 약 0.6em
    const tw = t => Math.max(...t.ticktext.map(x => x.length)) * REF.font * 0.6 + REF.tick + REF.yStand + 4;
    const t1 = ticksOf(ax, spec.unit), t2 = ax2 ? ticksOf(ax2, spec.unit2) : null;
    const ml = Math.max(REF.l, tw(t1)), mr = t2 ? Math.max(REF.l, tw(t2)) : REF.r;
    const layout = {
      width: W, height: H, font, paper_bgcolor: "#ffffff", plot_bgcolor: "#ffffff",
      title: { text: spec.title, x: 0.5, xanchor: "center", y: 1 - REF.titleY * k / H, yanchor: "middle", font: { ...font, size: REF.title * k } },
      showlegend: traces.length > 1,
      // 범례는 제목 아래·그림 영역 위 (막대를 가리지 않게)
      legend: { orientation: "h", x: 0.5, xanchor: "center", y: 1, yanchor: "bottom", yref: "paper", font, bgcolor: "rgba(0,0,0,0)",
                itemwidth: Math.max(30, REF.legItem * k), tracegroupgap: 0 },
      margin: { l: ml * k, r: mr * k, t: (REF.t + (traces.length > 1 ? 14 : 0)) * k, b: REF.b * k, pad: 0 },
      barmode: "group", bargap: 0.3, bargroupgap: 0.05, hovermode: "x unified",
      hoverlabel: { bgcolor: "#ffffff", bordercolor: "#a6a6a6", font: { family: FONT, size: 11, color: "#000000" } },
      // x축: 엑셀처럼 연도 경계에 눈금, 라벨은 'YY 를 그 연도 분기들 가운데에 (분기 이름은 마우스를 올리면)
      xaxis: { type: "category", range: [-0.5, n - 0.5], showticklabels: false, ticks: "",
               showline: atBottom, linecolor: AXIS, linewidth: REF.axis * k,
               showgrid: false, zeroline: false, automargin: false, fixedrange: false },
      yaxis: { range: [ax.min, ax.max], autorange: false, ...axisStyle, ...t1 },
      ...(ax2 ? { yaxis2: { overlaying: "y", side: "right", range: [ax2.min, ax2.max], autorange: false, ...axisStyle, ...t2 } } : {}),
      shapes: [
        ...(atBottom ? [] : [{ type: "line", xref: "paper", x0: 0, x1: 1, yref: "y", y0: 0, y1: 0, line: { color: AXIS, width: REF.axis * k }, layer: "above" }]),
        ...bounds.map(x => ({ type: "line", xref: "x", x0: x, x1: x, yref: "y", ysizemode: "pixel",
          yanchor: cross, y0: 0, y1: -REF.tick * k, line: { color: AXIS, width: REF.axis * k } })),
      ],
      annotations: [
        // 연도 라벨은 그림 아래 (가로축이 0 에서 교차해도)
        ...years.map(([yy, x]) => ({ xref: "x", x, yref: "paper", y: 0, yanchor: "top", yshift: -REF.xStand * k,
          showarrow: false, text: "'" + yy, font })),
        ...[[spec.unit, 0, "right"], ...(ax2 ? [[spec.unit2, 1, "left"]] : [])].filter(([u]) => UNIT[u]).map(([u, x, a]) => ({
          xref: "paper", x, xanchor: a, xshift: (a === "right" ? -1 : 1) * REF.yStand * k, yref: "paper", y: 1, yanchor: "bottom",
          yshift: REF.unitY * k, showarrow: false, text: UNIT[u], font })),
      ],
    };
    const config = { responsive: false, displaylogo: false, displayModeBar: "hover", locale: "ko",
      modeBarButtons: [[{ name: "그림 복사", icon: COPY_ICON, click: gd => copyChart(gd) }, "toImage"],
                       ["zoom2d", "pan2d", "resetScale2d"]],
      toImageButtonOptions: { format: "png", filename: spec.fname || spec.title, scale: 2 } };
    el.dataset.fname = config.toImageButtonOptions.filename;
    Plotly.newPlot(el, traces, layout, config);
  }

  // box 안의 .chart 칸마다 spec 을 그림
  window.drawCharts = function (box, specs) {
    if (!box) return;
    box.innerHTML = specs.map(() => `<div class="chart"></div>`).join("");
    load().then(() => {
      if (!box.isConnected) return;
      [...box.children].forEach((el, i) => draw(el, specs[i]));
    }).catch(e => { box.innerHTML = `<p class="muted">${e.message}</p>`; });
  };
})();
