// data/ 의 JSON만 읽는다 (API 직접 호출 금지)
const $ = s => document.querySelector(s);
// view: earn = 일반 기업 / fin = 금융사 (같은 화면을 열 구성만 바꿔 씀)
const state = { view: "earn", sec: "all", period: null, mode: "c", group: "issuer", inst: new Set(), q: "", sort: { key: "recent", dir: -1 }, open: null };
let U = null, E = null, F = {}, ROWS = []; // F: 상세 재무제표 요약(fs_index.json, 없어도 동작)
let NEW_FROM = "", LAST = null; // 이 날짜(YYYYMMDD) 이후 접수 공시에 N 표시 = 수집일 + 직전 영업일

// 수집일의 직전 영업일 (월요일 → 금요일). 아침 수집 땐 당일 공시가 아직 없으므로 전날 것도 '새 공시'로
function newFrom(day) {
  if (!day) return "";
  const d = new Date(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10));
  do d.setDate(d.getDate() - 1); while (d.getDay() === 0 || d.getDay() === 6);
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
}

const CLS = { Y: "유가", K: "코스닥", N: "코넥스", E: "비상장" };
const INST = { bond: "회사채", cp: "CP", stb: "전단채" }; // 회사채 = 공모 회사채 잔액
const EOK = 1e8;

const fmt = v => v == null || !isFinite(v) ? "–" : Math.round(v / EOK).toLocaleString("ko-KR");
const pct = v => v == null || !isFinite(v) ? "–" : (v > 0 ? "+" : "") + v.toFixed(1) + "%";
const cls = v => v == null || !isFinite(v) ? "" : v > 0 ? "up" : v < 0 ? "down" : "";
const fmtDt = s => s ? `${s.slice(0, 4)}.${s.slice(4, 6)}.${s.slice(6, 8)}` : "–";
// 정정 공시: 공시일은 최초 보고서 날짜, 옆에 '정정 MM.DD' (링크는 최신 정정본)
const firstDt = v => v.r0 ? v.r0.slice(0, 8) : v.dt;
const amendTag = (amd, dt) => amd
  ? `<span class="amend" title="정정 공시 ${fmtDt(amd)} (최초 ${fmtDt(dt)}) — 보고서 링크는 정정본">정정 ${amd.slice(4, 6)}.${amd.slice(6, 8)}</span>` : "";

function growth(cur, prev) {
  if (cur == null || prev == null || prev === 0) return null;
  if (prev < 0) return null; // 적자 기저는 증감률 의미 없음 → 표시 안 함
  return (cur / prev - 1) * 100;
}
function turn(cur, prev) { // 흑자전환/적자전환/적자지속
  if (cur == null || prev == null) return null;
  if (prev < 0 && cur >= 0) return "흑전";
  if (prev >= 0 && cur < 0) return "적전";
  if (prev < 0 && cur < 0) return "적지";
  return null;
}
// 손익 값: 분기 단독(rev/op/ni) 또는 누적(crev/cop/cni) — 화면 우상단 '분기/누적' 버튼
const pick = (v, k) => v == null ? null : (state.mode === "c" ? v["c" + k] : v[k]) ?? null;
function prevYear(p) { return `${+p.slice(0, 4) - 1}${p.slice(4)}`; }

// grp: 머리 첫 줄 묶음 (같은 grp 가 이어지면 한 칸으로), label "@py"/"@p" = 전년 동기·당기 분기명
const FS_COL = { key: "fsd", label: "연결/별도", l: true };
const pair = (k, grp, t) => [
  { key: k + "P", label: "@py", grp },
  { key: k, label: "@p", grp },
  { key: k + "Y", label: "증감률", g: true, t, grp },
];
const COLS = [
  { key: "name", label: "회사명", l: true },
  { key: "link", label: "공시 링크", l: true, nosort: true },
  { key: "cls", label: "상장유형", l: true },
  { key: "inst", label: "발행", l: true, nosort: true },
  FS_COL,
  ...pair("rev", "매출액(영업수익)"),
  ...pair("op", "영업이익", "opT"),
  ...pair("ni", "순이익", "niT"),
  { key: "opm", label: "영업이익률", r: true },
  { key: "nim", label: "순이익률", r: true },
  { key: "debt", label: "부채비율", r: true },
  { key: "dep", label: "차입금의존도", r: true },
  { key: "st", label: "잠정/확정", l: true },
  { key: "pdt", label: "잠정 발표일" },
  { key: "dt", label: "확정 발표일" },
];
// 금융사: 매출·부채비율·차입금의존도 대신 ROA·ROE·자본
const SEC = { bank: "은행·금융지주", life: "생명보험", nonlife: "손해보험·재보험", card: "카드·캐피탈", sec: "증권", etc: "기타 금융" };
const FCOLS = [
  { key: "name", label: "회사명", l: true },
  { key: "link", label: "공시 링크", l: true, nosort: true },
  { key: "sec", label: "업권", l: true },
  { key: "cls", label: "상장유형", l: true },
  { key: "inst", label: "발행", l: true, nosort: true },
  FS_COL,
  ...pair("op", "영업이익", "opT"),
  ...pair("ni", "순이익", "niT"),
  { key: "roa", label: "ROA(연환산)", r: true, d: 2 },
  { key: "roe", label: "ROE(연환산)", r: true },
  { key: "asset", label: "자산총계" },
  { key: "eq", label: "자본총계" },
  { key: "eqQ", label: "자본 QoQ", g: true },
  { key: "st", label: "잠정/확정", l: true },
  { key: "pdt", label: "잠정 발표일" },
  { key: "dt", label: "확정 발표일" },
];
const cols = () => state.view === "fin" ? FCOLS : COLS;
function prevQ(p) { const y = +p.slice(0, 4), q = +p.slice(5); return q === 1 ? `${y - 1}Q4` : `${y}Q${q - 1}`; }
// ROE 연환산: 분기 = 분기 순이익×4 ÷ 평균자본(전분기말·당분기말), 누적 = 누적 순이익×4/분기수 ÷ 평균자본(전년말·당분기말)
// ROA 도 같은 방식으로 평균자산 (k = "asset")
function roe(d, p, k = "eq") {
  const v = d[p]; if (!v || v[k] == null) return null;
  const q = +p.slice(5), b = state.mode === "c" ? d[`${+p.slice(0, 4) - 1}Q4`] : d[prevQ(p)];
  const ni = pick(v, "ni"); if (ni == null) return null;
  const avg = b && b[k] > 0 && v[k] > 0 ? (b[k] + v[k]) / 2 : v[k];
  return avg > 0 ? ni * (state.mode === "c" ? 4 / q : 4) / avg * 100 : null;
}

// 두 줄 머리: 묶음(grp) 있는 열은 첫 줄에 묶음 이름, 둘째 줄에 열 이름 / 없는 열은 두 줄 합침
function head(cols, key, dir) {
  const lab = c => c.label === "@p" ? state.period : c.label === "@py" ? prevYear(state.period) : c.label;
  const th = (c, span) => `<th class="${c.l ? "l" : ""}"${span} data-k="${c.nosort ? "" : c.key}">${lab(c)}${key === c.key ? (dir > 0 ? " ▲" : " ▼") : ""}</th>`;
  let r1 = "", r2 = "";
  for (let i = 0; i < cols.length; i++) {
    const c = cols[i];
    if (!c.grp) { r1 += th(c, ' rowspan="2"'); continue; }
    let n = 1;
    while (cols[i + n] && cols[i + n].grp === c.grp) n++;
    r1 += `<th class="grp" colspan="${n}">${c.grp}${state.mode === "c" ? "(누적)" : ""}</th>`;
    for (let j = 0; j < n; j++) r2 += th(cols[i + j], "");
    i += n - 1;
  }
  return `<tr>${r1}</tr>${r2 ? `<tr>${r2}</tr>` : ""}`;
}
// 둘째 줄 머리도 스크롤 때 고정: 첫 줄 높이만큼 아래에
function stickHead(sel) {
  const rows = document.querySelectorAll(`${sel} > thead > tr`); // 펼친 상세 표의 머리는 제외
  if (rows.length > 1) {
    const h = rows[0].getBoundingClientRect().height;
    rows[1].querySelectorAll("th").forEach(t => t.style.top = h + "px");
  }
}

// 잠정실적: {분기: {CFS|OFS: {rno, dt, unit, rev, op, ni, crev, ...}}} — 회사 기준(연결/별도)과 같은 것 우선
function prelimOf(cc, p, fs) {
  const pp = E.prelim && E.prelim.data && E.prelim.data[cc] && E.prelim.data[cc][p];
  if (!pp) return null;
  const k = pp[fs] ? fs : pp.CFS ? "CFS" : "OFS";
  return pp[k] ? { ...pp[k], fs: k } : null;
}

function build() {
  const p = state.period, py = prevYear(p);
  const PRE = (E.prelim && E.prelim.data) || {};
  ROWS = [];
  for (const cc of new Set([...Object.keys(E.companies), ...Object.keys(PRE)])) {
    const c = E.companies[cc] || { d: {}, fs: "CFS" };
    const pre = prelimOf(cc, p, c.fs);
    let v = c.d[p], st = "확정", fs = c.fs;
    if (!v || !v.rno) {                 // 정기보고서 전: 잠정실적이 있으면 그 숫자로
      if (!pre) continue;               // 비교 열로만 채워진 기간(보고서 없음)은 목록에서 제외
      v = pre; st = "잠정"; fs = pre.fs;
    }
    const u = U.companies[cc] || {};
    // 전년 동기는 정기보고서 값 — 잠정이 회사 기준과 연결/별도가 다르면 비교하지 않음
    const y = st === "잠정" && fs !== c.fs ? {} : (c.d[py] || {});
    ROWS.push({
      cc, name: u.name || cc, cls: u.cls || "E", listed: !!u.listed, issuer: u.issuer || [],
      bal: u.bal || {}, balAsof: u.bal_asof, fs, fsd: fs === "CFS" ? "연결" : "별도", sec: c.sec || "",
      st, pdt: pre ? pre.dt : "", prno: pre ? pre.rno : "",
      asset: v.asset ?? null, eq: v.eq ?? null,
      roe: st === "확정" ? roe(c.d, p) : null, roa: st === "확정" ? roe(c.d, p, "asset") : null,
      eqQ: (() => { const b = c.d[prevQ(p)]; return st === "확정" && b && b.eq > 0 && v.eq != null ? (v.eq / b.eq - 1) * 100 : null; })(),
      ...(() => {
        const rev = pick(v, "rev"), op = pick(v, "op"), ni = pick(v, "ni");
        const pr = pick(y, "rev"), po = pick(y, "op"), pn = pick(y, "ni");
        return {
          rev, revY: growth(rev, pr), revP: pr, opP: po, niP: pn,
          nim: rev && ni != null ? ni / rev * 100 : null,
          op, opY: growth(op, po), opT: turn(op, po),
          opm: rev && op != null ? op / rev * 100 : null,
          ni, niY: growth(ni, pn), niT: turn(ni, pn),
        };
      })(),
      debt: v.eq > 0 ? v.liab / v.eq * 100 : null,
      // 차입금의존도 = 차입금 ÷ 자산총계 (상세 재무제표가 이 분기 것일 때만)
      dep: st === "확정" && F[cc] && F[cc].p === p && !F[cc].na ? F[cc].dep : null,
      // 확정 발표일 = 최초 정기보고서 접수일(정정은 r0) — 잠정만 있으면 빈칸, 정렬은 dtKey(잠정 공시 순서 포함)
      dt: st === "확정" ? firstDt(v) : "", amd: st === "확정" && v.r0 ? v.dt : "", rno: v.rno || "",
      // 정렬 키 = 접수번호(같은 날은 일련번호 순서로 최신이 위로). 기본 정렬 recent = 잠정·확정 중 늦은 공시
      ...(() => {
        const cKey = st === "확정" ? (v.r0 || v.rno || v.dt) : null, pKey = pre ? pre.rno : null;
        const cNew = st === "확정" && firstDt(v) >= NEW_FROM, pNew = !!pre && pre.dt >= NEW_FROM;
        // N = 잠정이든 확정이든 최근에 나온 것 (정정 공시는 새 실적이 아니므로 N 없음)
        return { cKey, pKey, recent: [cKey, pKey].filter(Boolean).sort().pop() || null,
                 isNew: !!NEW_FROM && (cNew || pNew), newWhat: !NEW_FROM ? "" : cNew && pNew ? "잠정·확정" : cNew ? "확정" : pNew ? "잠정" : "" };
      })(),
    });
  }
}

function filtered() {
  const q = state.q.trim().toLowerCase();
  return ROWS.filter(r => {
    if ((state.view === "fin") !== !!r.sec) return false; // 금융사는 금융사 탭에만
    if (state.view === "fin" && state.sec !== "all" && r.sec !== state.sec) return false;
    if (state.group === "issuer" && !r.issuer.length) return false;
    if (state.group === "listed" && !r.listed) return false;
    if (state.group === "unlisted-issuer" && (r.listed || !r.issuer.length)) return false;
    for (const i of state.inst) if (!r.issuer.includes(i)) return false;
    if (q && !r.name.toLowerCase().includes(q)) return false;
    return true;
  });
}

function render() {
  const { key, dir } = state.sort;
  const sk = key === "dt" ? "cKey" : key === "pdt" ? "pKey" : key;
  const rows = filtered().sort((a, b) => {
    const x = a[sk], y = b[sk];
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    return (typeof x === "string" ? x.localeCompare(y, "ko") : x - y) * dir;
  });

  if (state.open && E.companies[state.open]) loadHist(state.open); // 과거 분기 (처음 펼칠 때 한 번)
  const COLS = cols();
  $("#tbl thead").innerHTML = head(COLS, key, dir);
  stickHead("#tbl");

  const rowHtml = r => `<tr class="row" data-cc="${r.cc}">` + COLS.map(c => {
      if (c.key === "sec") return `<td class="l">${SEC[r.sec] || ""}</td>`;
      if (c.key === "fsd") return `<td class="l">${r.fsd}</td>`;
      if (c.key === "st") return `<td class="l">${r.st === "잠정" ? '<span class="pre" title="정기보고서 전 잠정실적(공정공시) 숫자">잠정</span>' : "확정"}</td>`;
      if (c.key === "pdt") return `<td>${r.prno ? `<a class="dartlink" href="https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${r.prno}" target="_blank" rel="noopener" title="잠정실적 공시">${fmtDt(r.pdt)}</a>` : "–"}</td>`;
      if (c.r) return `<td class="${r[c.key] < 0 ? "down" : ""}">${r[c.key] == null || !isFinite(r[c.key]) ? "–" : r[c.key].toFixed(c.d || 1) + "%"}</td>`;
      if (c.key === "name") return `<td class="l">${r.name}${r.isNew ? `<span class="new" title="최근 ${r.newWhat} 공시 (수집일·직전 영업일 접수)">N</span>` : ""}</td>`;
      if (c.key === "link") return `<td class="l">${r.rno ? `<a class="dartlink" href="https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${r.rno}" target="_blank" rel="noopener">${r.st === "잠정" ? "잠정공시" : "보고서"}</a>` : "–"}</td>`;
      if (c.key === "cls") return `<td class="l">${CLS[r.cls] || r.cls}</td>`;
      if (c.key === "inst") return `<td class="l">${r.issuer.map(i => `<span class="badge">${INST[i]}</span>`).join("")}</td>`;
      if (c.key === "dt") return `<td>${r.dt ? amendTag(r.amd, r.dt) + fmtDt(r.dt) : "–"}</td>`;
      if (c.g) {
        const t = c.t && r[c.t];
        if (t) return `<td class="${t === "흑전" ? "up" : "down"}">${t}</td>`;
        return `<td class="${cls(r[c.key])}">${pct(r[c.key])}</td>`;
      }
      if (c.key === "opm" || c.key === "debt" || c.key === "dep") return `<td>${r[c.key] == null ? "–" : r[c.key].toFixed(1) + "%"}</td>`;
      return `<td>${fmt(r[c.key])}</td>`;
    }).join("") + "</tr>";
  LAST = { rows, rowHtml }; // 엑셀 받기: 1,000개 제한 없이 전체
  const html = [];
  for (const r of rows.slice(0, 1000)) {
    html.push(rowHtml(r));
    if (state.open === r.cc) html.push(state.view === "fin" ? finDetail(r) : detail(r));
  }
  $("#tbl tbody").innerHTML = html.join("");
  const op = state.open && rows.find(r => r.cc === state.open);
  if (op && E.companies[op.cc]) {
    const w = $("#tbl .dtable"); if (w) w.scrollLeft = w.scrollWidth; // 최신 분기(오른쪽 끝)가 보이게
    drawCharts($("#tbl .dcharts"), chartSpecs(op));
  }
  // 새 공시 수: 이 필터 안 / 전체 — 다른 필터에 숨은 새 공시도 알 수 있게
  const nNew = rows.filter(r => r.isNew).length, nAll = ROWS.filter(r => r.isNew && (state.view === "fin") === !!r.sec).length;
  $("#status").textContent = `${state.period}${state.mode === "c" ? " 누적" : ""} · ${rows.length.toLocaleString("ko-KR")}개사` +
    (rows.some(r => r.st === "잠정") ? ` (잠정 ${rows.filter(r => r.st === "잠정").length}개사)` : "") +
    ` · 새 공시(N) ${nNew}건${nAll !== nNew ? ` (전체 ${nAll}건)` : ""}` +
    (key === "recent" ? " · 최근 공시순(잠정·확정 중 늦은 것)" : "") +
    (rows.length > 1000 ? " (상위 1,000개 표시 — 검색·필터로 좁혀주세요)" : "");
  if (key !== "recent") {  // 열 머리로 다른 정렬을 고른 뒤 기본(최근 공시순)으로 돌아가기
    const b = document.createElement("button");
    b.className = "linkbtn"; b.textContent = "최근 공시순으로";
    b.onclick = () => { state.sort = { key: "recent", dir: -1 }; render(); };
    $("#status").append(" · ", b);
  }
}

// 상세 맨 위 잠정실적 한 줄 (정기보고서가 나온 뒤에도 비교용으로)
function preLine(r) {
  const v = prelimOf(r.cc, state.period, r.fs);
  if (!v) return "";
  const k = x => fmt(state.mode === "c" ? v["c" + x] : v[x]);
  return `<div class="muted" style="margin-bottom:6px">잠정실적(${state.period}${state.mode === "c" ? " 누적" : ""}, ${fmtDt(v.dt)} 공시, ${v.fs === "CFS" ? "연결" : "별도"}, 억원): ` +
    `매출 ${k("rev")} · 영업이익 ${k("op")} · 순이익 ${k("ni")}${v.nic != null ? ` (지배주주 ${k("nic")})` : ""}</div>`;
}

function detail(r) {
  const c = E.companies[r.cc];
  if (!c) return `<tr class="detail"><td colspan="${COLS.length}">${preLine(r)}</td></tr>`;
  const M = hmap(r.cc), ps = Object.keys(M); // 최근 20개 분기, 과거 → 최신 (최신이 오른쪽)
  const line = (lab, f) => `<tr><th class="l">${lab}</th>${ps.map(p => `<td>${f(M[p])}</td>`).join("")}</tr>`;
  const bal = Object.entries(INST).map(([k, n]) => `${n} ${fmt(r.bal[k])}`).join(" · ");
  const f = F[r.cc];
  const brw = f && f.items && !f.na
    ? `<div class="muted" style="margin-bottom:6px">차입금(${f.p}, ${f.fs === "CFS" ? "연결" : "별도"}, 억원): ${fmt(f.brw)}` +
      (f.items.length ? ` = ${f.items.map(([n, a]) => `${n} ${fmt(a)}`).join(" + ")}` : "") +
      ` · 차입금의존도 ${f.dep == null ? "–" : f.dep.toFixed(1) + "%"}</div>`
    : "";
  return `<tr class="detail"><td colspan="${COLS.length}">${indLine(c)}${preLine(r)}
    <div class="muted" style="margin-bottom:6px">${c.fs === "CFS" ? "연결" : "별도"} · 미상환 잔액(${r.balAsof || "–"}, 억원, 회사채는 공모): ${bal}</div>${brw}
    ${histNote(r.cc)}<div class="dflex"><div class="dtable"><table><thead><tr><th class="l"></th>${ps.map(p => M[p].rs ? `<th title="이후 보고서에서 회사가 재작성한 숫자">${p}*</th>` : `<th>${p}</th>`).join("")}</tr></thead><tbody>
      ${line(state.mode === "c" ? "매출(누적)" : "매출", v => fmt(pick(v, "rev")))}
      ${line(state.mode === "c" ? "영업이익(누적)" : "영업이익", v => fmt(pick(v, "op")))}
      ${line(state.mode === "c" ? "순이익(누적)" : "순이익", v => fmt(pick(v, "ni")))}
      ${line("자산총계", v => fmt(v.asset))}
      ${line("부채총계", v => fmt(v.liab))}
      ${line("자본총계", v => fmt(v.eq))}
      ${line("부채비율", v => v.eq > 0 ? (v.liab / v.eq * 100).toFixed(1) + "%" : "–")}
      <tr><th class="l">차입금의존도</th>${ps.map(p => {
        const d = depOf(r.cc, p); // 분기별 (상세 재무제표 기준)
        return `<td>${d == null ? "–" : d.toFixed(1) + "%"}</td>`;
      }).join("")}</tr>
    </tbody></table></div><div class="dcharts"></div></div></td></tr>`;
}

// ── 과거 실적(data/hist/<기업코드>.json, 장기 DB에서 매일 밤 갱신) ─────────────
// 회사를 펼칠 때 그 회사 파일만 불러옴. 최근 6개 분기는 earnings.json 숫자가 우선.
const NQ = 20;                       // 상세 표·차트 분기 수 (5년)
const HK = ["rev", "op", "ni", "crev", "cop", "cni", "asset", "liab", "eq"];
const H = {};                        // 기업코드 → 파일 내용 | "loading" | "none"
function loadHist(cc) {
  if (H[cc]) return;
  H[cc] = "loading";
  fetch(`data/hist/${cc}.json`).then(r => r.ok ? r.json() : null).catch(() => null).then(j => {
    H[cc] = j || "none";
    if (state.open === cc) render();
  });
}
function hmap(cc) {
  const c = E.companies[cc], h = H[cc], hv = h && typeof h === "object" ? h[c.fs] || {} : {};
  let [y, q] = E.periods[E.periods.length - 1].split("Q").map(Number);
  const ps = [];
  for (let i = 0; i < NQ; i++) { ps.unshift(`${y}Q${q}`); if (--q === 0) { y--; q = 4; } }
  // ROE 등 평균 계산용으로 창 바로 앞 분기들도 같이 (전분기말·전년말)
  const all = [...Array.from({ length: 4 }, (_, i) => { let yy = +ps[0].slice(0, 4), qq = +ps[0].slice(5) - (i + 1); while (qq <= 0) { yy--; qq += 4; } return `${yy}Q${qq}`; }).reverse(), ...ps];
  const M = {};
  for (const p of all) {
    const a = hv[p], v = {};
    if (a) { HK.forEach((k, i) => { if (a[i] != null) v[k] = a[i] * 1e6; }); if (a[9]) v.rs = 1; }
    if (c.d[p]) Object.assign(v, c.d[p]);
    if (HK.some(k => v[k] != null)) M[p] = v;
  }
  // 앞쪽 빈 분기는 빼고, 창 앞 분기는 계산용으로만 (열에는 안 나옴)
  const out = {}, first = ps.findIndex(p => M[p]);
  if (first >= 0) ps.slice(first).forEach(p => out[p] = M[p] || {});
  Object.defineProperty(out, "_all", { value: M }); // roe 계산용
  return out;
}
// 차입금의존도(%): 최근 분기는 fs_index(h), 그 이전은 장기 DB 전체 재무제표로 계산한 값(hist.dep)
function depOf(cc, p) {
  const f = F[cc], h = H[cc];
  if (f && f.h && f.h[p] != null) return f.h[p];
  return h && typeof h === "object" && h.dep && h.dep[p] != null ? h.dep[p] : null;
}
const histNote = cc => H[cc] === "loading" ? `<div class="muted" style="margin-bottom:6px">과거 분기 불러오는 중…</div>` : "";

// 상세 표 아래 차트 (표와 같은 최근 20개 분기, 분기/누적 버튼을 따름)
function chartSpecs(r) {
  const M = hmap(r.cc), ps = Object.keys(M);
  const cats = ps;
  // 누적 버튼이면 차트는 최근 4분기 합(LTM) — 연초 누적은 1분기마다 꺾여 추세가 안 보여서
  const ltm = state.mode === "c";
  const cm = ltm ? "(4분기 누적)" : "";
  const eok = x => x == null || !isFinite(x) ? null : Math.round(x / EOK);
  const r1 = x => x == null || !isFinite(x) ? null : Math.round(x * 100) / 100;
  const prevQ = p => { let y = +p.slice(0, 4), q = +p.slice(5) - 1; if (!q) { y--; q = 4; } return `${y}Q${q}`; };
  const flow = (p, k) => { // 분기 단독 또는 4분기 합 (4개 분기가 다 있어야)
    if (!ltm) return M[p] && M[p][k] != null ? M[p][k] : null;
    let s = 0;
    for (let i = 0, q = p; i < 4; i++, q = prevQ(q)) { const v = M._all[q]; if (!v || v[k] == null) return null; s += v[k]; }
    return s;
  };
  const ser = f => ps.map(p => f(M[p], p));
  const fn = t => `${r.name}_${t}`;
  const opni = { title: `영업이익·순이익${cm}`, cats, unit: "억원", fname: fn("영업이익·순이익"),
    bars: [{ name: "영업이익", y: ser((v, p) => eok(flow(p, "op"))) }, { name: "순이익", y: ser((v, p) => eok(flow(p, "ni"))) }] };
  if (state.view === "fin") return [
    opni,
    { title: "ROE·ROA(연환산)", cats, unit: "%", unit2: "%", fname: fn("ROE·ROA"),
      lines: [{ name: "ROE", y: ser((v, p) => r1(roe(M._all, p))) }], lines2: [{ name: "ROA(우)", y: ser((v, p) => r1(roe(M._all, p, "asset"))) }] },
    { title: "자산총계·자본/자산", cats, unit: "억원", unit2: "%", fname: fn("자산·자본비율"),
      bars: [{ name: "자산총계", y: ser(v => eok(v.asset)) }],
      lines2: [{ name: "자본/자산(우)", y: ser(v => v.asset > 0 && v.eq != null ? r1(v.eq / v.asset * 100) : null) }] },
  ];
  return [
    { title: `매출·영업이익률${cm}`, cats, unit: "억원", unit2: "%", fname: fn("매출·영업이익률"),
      bars: [{ name: "매출", y: ser((v, p) => eok(flow(p, "rev"))) }],
      lines2: [{ name: "영업이익률(우)", y: ser((v, p) => { const a = flow(p, "rev"), o = flow(p, "op"); return a && o != null ? r1(o / a * 100) : null; }) }] },
    opni,
    { title: "부채비율·차입금의존도", cats, unit: "%", unit2: "%", fname: fn("부채비율·차입금의존도"),
      lines: [{ name: "부채비율", y: ser(v => v.eq > 0 ? r1(v.liab / v.eq * 100) : null) }],
      lines2: [{ name: "차입금의존도(우)", y: ps.map(p => { const d = depOf(r.cc, p); return d == null ? null : r1(d); }) }] },
  ];
}

// 상세 맨 위: 업종(DART 업종코드 기준 KSIC 대›중›세분류), 금융사는 이 화면의 업권 분류도
const indLine = c => c.ind || c.sec
  ? `<div style="margin-bottom:6px">${c.sec ? `<span class="badge">${SEC[c.sec]}</span> ` : ""}<span class="muted">업종: ${c.ind || "–"}</span></div>` : "";

function finDetail(r) {
  const c = E.companies[r.cc];
  if (!c) return `<tr class="detail"><td colspan="${FCOLS.length}">${preLine(r)}</td></tr>`;
  const M = hmap(r.cc), ps = Object.keys(M);
  const line = (lab, f) => `<tr><th class="l">${lab}</th>${ps.map(p => `<td>${f(M[p], p)}</td>`).join("")}</tr>`;
  const bal = Object.entries(INST).map(([k, n]) => `${n} ${fmt(r.bal[k])}`).join(" · ");
  const pc = x => x == null || !isFinite(x) ? "–" : x.toFixed(1) + "%";
  return `<tr class="detail"><td colspan="${FCOLS.length}">${indLine(c)}${preLine(r)}
    <div class="muted" style="margin-bottom:6px">${c.fs === "CFS" ? "연결" : "별도"} · 미상환 잔액(${r.balAsof || "–"}, 억원, 회사채는 공모): ${bal}</div>
    ${histNote(r.cc)}<div class="dflex"><div class="dtable"><table><thead><tr><th class="l"></th>${ps.map(p => M[p].rs ? `<th title="이후 보고서에서 회사가 재작성한 숫자">${p}*</th>` : `<th>${p}</th>`).join("")}</tr></thead><tbody>
      ${line(state.mode === "c" ? "영업이익(누적)" : "영업이익", v => fmt(pick(v, "op")))}
      ${line(state.mode === "c" ? "순이익(누적)" : "순이익", v => fmt(pick(v, "ni")))}
      ${line("ROA(연환산)", (v, p) => { const x = roe(M._all, p, "asset"); return x == null || !isFinite(x) ? "–" : x.toFixed(2) + "%"; })}
      ${line("ROE(연환산)", (v, p) => pc(roe(M._all, p)))}
      ${line("자산총계", v => fmt(v.asset))}
      ${line("부채총계", v => fmt(v.liab))}
      ${line("자본총계", v => fmt(v.eq))}
      ${line("자본 / 자산", v => v.asset > 0 && v.eq != null ? pc(v.eq / v.asset * 100) : "–")}
    </tbody></table></div><div class="dcharts"></div></div></td></tr>`;
}

function bind() {
  $("#sec").onclick = e => {
    const b = e.target.closest("button"); if (!b) return;
    state.sec = b.dataset.v;
    $("#sec").querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b));
    render();
  };
  $("#period").onchange = e => { state.period = e.target.value; build(); render(); };
  $("#mode").onclick = e => {
    const b = e.target.closest("button");
    if (!b) return;
    state.mode = b.dataset.v;
    $("#mode").querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b));
    build(); render();
  };
  $("#q").oninput = e => { state.q = e.target.value; render(); };
  $("#group").onclick = e => {
    const b = e.target.closest("button"); if (!b) return;
    state.group = b.dataset.v;
    $("#group").querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b));
    render();
  };
  $("#inst").onclick = e => {
    const b = e.target.closest("button"); if (!b) return;
    const v = b.dataset.v;
    state.inst.has(v) ? state.inst.delete(v) : state.inst.add(v);
    b.classList.toggle("on", state.inst.has(v));
    render();
  };
  $("#tbl thead").onclick = e => {
    const k = e.target.closest("th")?.dataset.k; if (!k) return;
    state.sort = state.sort.key === k ? { key: k, dir: -state.sort.dir } : { key: k, dir: cols().find(c => c.key === k).l ? 1 : -1 };
    render();
  };
  $("#tbl tbody").onclick = e => {
    if (e.target.closest("a")) return; // 공시 링크 클릭은 펼치기 없이 이동
    const tr = e.target.closest("tr.row"); if (!tr) return;
    state.open = state.open === tr.dataset.cc ? null : tr.dataset.cc;
    render();
  };
}

// ───────── 발행사 리스트 탭 ─────────
const ICOLS = [
  { key: "cc", label: "기업코드", l: true },
  { key: "name", label: "기업명", l: true },
  { key: "mkt", label: "상장", l: true },
  { key: "asof", label: "최근 공시 기준", l: true },
  { key: "bond", label: "공모 회사채" },
  { key: "bpriv", label: "사모 회사채(참고)" }, // 사모사채·사모 CB/BW — 발행사 집계·총액에서 제외
  { key: "cp", label: "기업어음(CP)" },
  { key: "stb", label: "단기사채(전단채)" },
  { key: "cpstb", label: "CP+전단채" },
  { key: "total", label: "총" },
];
const ist = { sort: { key: "total", dir: -1 }, q: "", f: "all" };
let IROWS = [];

function buildIssuers() {
  IROWS = [];
  for (const [cc, u] of Object.entries(U.companies)) {
    const b = u.bal || {};
    const bond = b.bond || 0, cp = b.cp || 0, stb = b.stb || 0, bpriv = b.bond_priv || 0; // bond = 공모 회사채
    // 잔액 없는 기업도 모두 포함 (has: 잔액 > 0, notbl: 보고서에 잔액 표 없음)
    const has = bond > 0 || cp > 0 || stb > 0;
    const notbl = !u.bal || Object.values(u.bal).every(v => v == null);
    IROWS.push({ cc, name: u.name || cc, mkt: CLS[u.cls] || u.cls || "", asof: u.bal_asof || "", bond, bpriv, cp, stb, has, notbl,
                 cpstb: cp + stb, total: bond + cp + stb });
  }
}

function renderIssuers() {
  const { key, dir } = ist.sort;
  const q = ist.q.trim().toLowerCase();
  const rows = IROWS.filter(r => !q || r.name.toLowerCase().includes(q) || r.cc.includes(q))
    .filter(r => ist.f === "all" || (ist.f === "has" ? r.has : ist.f === "zero" ? !r.has && !r.notbl : r.notbl))
    .sort((a, b) => {
      const x = a[key], y = b[key];
      return (typeof x === "string" ? x.localeCompare(y, "ko") : x - y) * dir;
    });
  $("#itbl thead").innerHTML = "<tr>" + ICOLS.map(c =>
    `<th class="${c.l ? "l" : ""}" data-k="${c.key}">${c.label}${key === c.key ? (dir > 0 ? " ▲" : " ▼") : ""}</th>`
  ).join("") + "</tr>";
  const num = v => v > 0 ? fmt(v) : "–";
  $("#itbl tbody").innerHTML = rows.map(r =>
    `<tr><td class="l">${r.cc}</td><td class="l">${r.name}</td><td class="l">${r.mkt}</td><td class="l">${r.asof || (r.notbl ? "잔액 표 없음" : "–")}</td>` +
    ["bond", "bpriv", "cp", "stb", "cpstb", "total"].map(k => `<td>${num(r[k])}</td>`).join("") + "</tr>"
  ).join("");
  const sum = k => rows.reduce((s, r) => s + r[k], 0);
  let tf = $("#itbl tfoot");
  if (!tf) { tf = document.createElement("tfoot"); $("#itbl").appendChild(tf); }
  tf.innerHTML = `<tr><td class="l" colspan="4">합계 (${rows.length.toLocaleString("ko-KR")}개사)</td>` +
    ["bond", "bpriv", "cp", "stb", "cpstb", "total"].map(k => `<td>${fmt(sum(k))}</td>`).join("") + "</tr>";
  const n = v => v.toLocaleString("ko-KR");
  const nHas = IROWS.filter(r => r.has).length, nTbl = IROWS.filter(r => r.notbl).length;
  $("#ifilt [data-v=notbl]").hidden = !nTbl;
  $("#istatus").textContent = `표시 ${n(rows.length)}개사 · 전체 ${n(IROWS.length)} = 잔액 있음 ${n(nHas)} + 잔액 0 ${n(IROWS.length - nHas - nTbl)}${nTbl ? ` + 잔액 표 없음 ${n(nTbl)}` : ""} · 목록 갱신 ${U.updated}`;
}

function bindIssuers() {
  $("#iq").oninput = e => { ist.q = e.target.value; renderIssuers(); };
  $("#ifilt").onclick = e => {
    const b = e.target.closest("button"); if (!b) return;
    ist.f = b.dataset.v;
    $("#ifilt").querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b));
    renderIssuers();
  };
  $("#itbl thead").onclick = e => {
    const k = e.target.closest("th")?.dataset.k; if (!k) return;
    ist.sort = ist.sort.key === k ? { key: k, dir: -ist.sort.dir }
      : { key: k, dir: ICOLS.find(c => c.key === k).l ? 1 : -1 };
    renderIssuers();
  };
}

// ───────── 그룹 실적 탭 (공정위 기업집단, 계열사 별도 합산) ─────────
let S = null, GROWS = [];
const gst = { period: null, mode: "c", fin: "nf", q: "", sort: { key: "rank", dir: 1 }, open: null };
const gpick = (v, k) => v == null ? null : (gst.mode === "c" ? v["c" + k] : v[k]) ?? null;
const inFin = fin => gst.fin === "all" || (gst.fin === "f" ? !!fin : !fin);
const gname = cc => (U && U.companies[cc] && U.companies[cc].name) || cc;
const FLOWS = ["rev", "op", "ni"];

// 회사 목록 ms([기업코드, 금융]) 의 기간 p 별도 합산. YoY 는 올해·전년 둘 다 있는 회사끼리만
function agg(ms, p) {
  const py = prevYear(p), o = { n: 0, asset: null, liab: null, eq: null };
  const cur = {}, prv = {}, cnt = {};
  for (const k of FLOWS) { o[k] = null; cur[k] = 0; prv[k] = 0; cnt[k] = 0; }
  for (const [cc] of ms) {
    const c = S.companies[cc]; if (!c) continue;
    const v = c.d[p]; if (!v || !v.rno) continue; // 이 분기 보고서가 있는 회사만
    const y = c.d[py];
    o.n++;
    for (const k of FLOWS) {
      const a = gpick(v, k); if (a == null) continue;
      o[k] = (o[k] || 0) + a;
      const b = gpick(y, k);
      if (b != null) { cur[k] += a; prv[k] += b; cnt[k]++; }
    }
    for (const k of ["asset", "liab", "eq"]) if (v[k] != null) o[k] = (o[k] || 0) + v[k];
  }
  for (const k of FLOWS) {
    o[k + "Y"] = cnt[k] ? growth(cur[k], prv[k]) : null;
    o[k + "T"] = cnt[k] && k !== "rev" ? turn(cur[k], prv[k]) : null;
  }
  o.opm = o.rev && o.op != null ? o.op / o.rev * 100 : null;
  o.debt = o.eq > 0 ? o.liab / o.eq * 100 : null;
  return o;
}

const GCOLS = [
  { key: "rank", label: "순위", l: true },
  { key: "name", label: "그룹", l: true },
  { key: "n", label: "집계" },
  { key: "rev", label: "매출" },
  { key: "revY", label: "YoY", g: true },
  { key: "op", label: "영업이익" },
  { key: "opY", label: "YoY", g: true, t: "opT" },
  { key: "opm", label: "영업이익률", r: true },
  { key: "ni", label: "순이익" },
  { key: "niY", label: "YoY", g: true, t: "niT" },
  { key: "asset", label: "자산총계" },
  { key: "debt", label: "부채비율", r: true },
];

function buildGroups() {
  // 순위: 공정위 소속회사 자산총액(금융보험업 제외) 순 — 공정위 공식 순위(금융사는 자본총계로 계산)와 거의 같음
  const order = Object.entries(S.groups).sort((a, b) => (b[1].nf ?? b[1].a) - (a[1].nf ?? a[1].a));
  GROWS = order.map(([g, G], i) => {
    const ms = G.m.filter(x => inFin(x[1]));
    return { g, name: g, rank: i + 1, tot: G.n, ms, ...agg(ms, gst.period) };
  }).filter(r => r.ms.length); // 이 범위(비금융/금융)에 DART 회사가 없는 그룹은 숨김
}

const gy = (v, t) => t ? `<td class="${t === "흑전" ? "up" : "down"}">${t}</td>` : `<td class="${cls(v)}">${pct(v)}</td>`;
const rpct = v => v == null ? "–" : v.toFixed(1) + "%";

function renderGroups() {
  const { key, dir } = gst.sort;
  const q = gst.q.trim().toLowerCase();
  const rows = GROWS.filter(r => !q || r.name.toLowerCase().includes(q) || r.ms.some(([cc]) => gname(cc).toLowerCase().includes(q)))
    .sort((a, b) => {
      const x = a[key], y = b[key];
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return (typeof x === "string" ? x.localeCompare(y, "ko") : x - y) * dir;
    });
  $("#gtbl thead").innerHTML = "<tr>" + GCOLS.map(c =>
    `<th class="${c.l ? "l" : ""}" data-k="${c.key}">${c.label}${key === c.key ? (dir > 0 ? " ▲" : " ▼") : ""}</th>`).join("") + "</tr>";
  const html = [];
  for (const r of rows) {
    html.push(`<tr class="row" data-g="${r.g}">` + GCOLS.map(c => {
      if (c.key === "rank") return `<td class="l">${r.rank}</td>`;
      if (c.key === "name") return `<td class="l">${r.name}</td>`;
      if (c.key === "n") return `<td title="이 분기 실적이 있는 회사 / DART에서 찾은 소속회사 (공정위 전체 ${r.tot}개)">${r.n} / ${r.ms.length}</td>`;
      if (c.g) return gy(r[c.key], c.t && r[c.t]);
      if (c.r) return `<td>${rpct(r[c.key])}</td>`;
      return `<td>${fmt(r[c.key])}</td>`;
    }).join("") + "</tr>");
    if (gst.open === r.g) html.push(gdetail(r));
  }
  $("#gtbl tbody").innerHTML = html.join("");
  const has = rows.filter(r => r.n).length;
  $("#gstatus").textContent = `${gst.period}${gst.mode === "c" ? " 누적" : ""} · ${rows.length}개 그룹 (실적 있는 그룹 ${has}) · ` +
    `${{ nf: "비금융 계열사", all: "금융 포함 전체 계열사", f: "금융 계열사만" }[gst.fin]} 별도 합산 · 그룹을 누르면 분기 추이와 계열사별 실적`;
}

function gdetail(r) {
  const ps = S.periods, G = S.groups[r.g];
  const parts = [["비금융", r.ms.filter(x => !x[1])], ["금융", r.ms.filter(x => x[1])]].filter(([, m]) => m.length);
  const series = parts.length > 1 ? [["합계", r.ms], ...parts] : [["합계", r.ms]];
  const LAB = { rev: "매출", op: "영업이익", ni: "순이익" };
  const yo = (o, k) => {
    const t = o[k + "T"];
    if (t) return `<small class="${t === "흑전" ? "up" : "down"}">${t}</small>`;
    return o[k + "Y"] == null ? "" : `<small class="${cls(o[k + "Y"])}">${pct(o[k + "Y"])}</small>`;
  };
  const trend = series.map(([lab, m]) => {
    const by = Object.fromEntries(ps.map(p => [p, agg(m, p)]));
    return FLOWS.map(k => `<tr><th class="l">${lab} ${LAB[k]}${gst.mode === "c" ? "(누적)" : ""}</th>` +
      ps.map(p => `<td>${by[p].n ? fmt(by[p][k]) + " " + yo(by[p], k) : "–"}</td>`).join("") + "</tr>").join("") +
      `<tr><th class="l">${lab} 부채비율</th>${ps.map(p => `<td>${rpct(by[p].debt)}</td>`).join("")}</tr>` +
      `<tr><th class="l">${lab} 집계 회사</th>${ps.map(p => `<td>${by[p].n}</td>`).join("")}</tr>`;
  }).join("");

  // 선택 분기 계열사별 (실적 있는 회사 먼저, 매출 큰 순)
  const p = gst.period, py = prevYear(p);
  const mem = r.ms.map(([cc, fin]) => {
    const c = S.companies[cc], v = c && c.d[p], y = c && c.d[py];
    const ok = !!(v && v.rno);
    const o = { cc, fin, ok, name: gname(cc), cls: (U && U.companies[cc] && U.companies[cc].cls) || "E" };
    if (ok) {
      for (const k of FLOWS) { o[k] = gpick(v, k); o[k + "Y"] = growth(o[k], gpick(y, k)); o[k + "T"] = k === "rev" ? null : turn(o[k], gpick(y, k)); }
      o.debt = v.eq > 0 ? v.liab / v.eq * 100 : null; o.dt = firstDt(v); o.amd = v.r0 ? v.dt : ""; o.rno = v.rno;
    }
    return o;
  }).sort((a, b) => (b.ok - a.ok) || ((b.rev ?? -Infinity) - (a.rev ?? -Infinity)));
  const memRows = mem.map(m => `<tr${m.ok ? "" : ' class="muted"'}><td class="l">${m.name}${m.fin ? ' <span class="badge">금융</span>' : ""}</td>` +
    `<td class="l">${CLS[m.cls] || m.cls}</td>` +
    (m.ok ? FLOWS.map(k => `<td>${fmt(m[k])}</td>${gy(m[k + "Y"], m[k + "T"])}`).join("") +
      `<td>${rpct(m.debt)}</td><td><a class="dartlink" href="https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${m.rno}" target="_blank" rel="noopener">${fmtDt(m.dt)}</a>${amendTag(m.amd, m.dt)}</td>`
      : `<td colspan="8" class="l">${p} 실적 없음 (아직 미공시 또는 DART 재무 데이터 없음)</td>`) + "</tr>").join("");
  const off = G.n - G.m.length;
  return `<tr class="detail"><td colspan="${GCOLS.length}">
    <div class="muted" style="margin-bottom:6px">${r.g} · 공정위 소속회사 ${G.n}개 중 DART에서 찾은 ${G.m.length}개${off ? ` (나머지 ${off}개는 DART 정기공시 대상 아님 — 소규모 비상장·해외법인 등)` : ""} · 별도 합산, 억원</div>
    <table><thead><tr><th class="l"></th>${ps.map(p => `<th>${p}</th>`).join("")}</tr></thead><tbody>${trend}</tbody></table>
    <div class="muted" style="margin:10px 0 6px">${p}${gst.mode === "c" ? " 누적" : ""} 계열사별 (별도)</div>
    <table><thead><tr><th class="l">회사</th><th class="l">상장</th><th>매출</th><th>YoY</th><th>영업이익</th><th>YoY</th><th>순이익</th><th>YoY</th><th>부채비율</th><th>공시일</th></tr></thead>
    <tbody>${memRows}</tbody></table></td></tr>`;
}

function bindGroups() {
  $("#gperiod").onchange = e => { gst.period = e.target.value; buildGroups(); renderGroups(); };
  const chips = (sel, f) => $(sel).onclick = e => {
    const b = e.target.closest("button"); if (!b) return;
    $(sel).querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b));
    f(b.dataset.v); buildGroups(); renderGroups();
  };
  chips("#gmode", v => gst.mode = v);
  chips("#gfin", v => gst.fin = v);
  $("#gq").oninput = e => { gst.q = e.target.value; renderGroups(); };
  $("#gtbl thead").onclick = e => {
    const k = e.target.closest("th")?.dataset.k; if (!k) return;
    gst.sort = gst.sort.key === k ? { key: k, dir: -gst.sort.dir } : { key: k, dir: GCOLS.find(c => c.key === k).l ? 1 : -1 };
    renderGroups();
  };
  $("#gtbl tbody").onclick = e => {
    if (e.target.closest("a")) return;
    const tr = e.target.closest("tr.row"); if (!tr) return;
    gst.open = gst.open === tr.dataset.g ? null : tr.dataset.g;
    renderGroups();
  };
}

// ───────── 탭 전환 ─────────
function showTab(t) {
  $("#tabs").querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.tab === t));
  $("#tab-earn").hidden = t !== "earn" && t !== "fin"; // 분기 실적·금융사는 같은 화면, 열 구성만 다름
  $("#tab-iss").hidden = t !== "iss";
  $("#tab-grp").hidden = t !== "grp";
  if (t === "earn" || t === "fin") {
    const fin = t === "fin";
    $("#sec").hidden = !fin;
    $("#note-earn").hidden = fin;
    $("#note-fin").hidden = !fin;
    if (state.view !== t) {
      state.view = t; state.open = null;
      if (state.sort.key !== "recent" && !cols().some(c => c.key === state.sort.key)) state.sort = { key: "recent", dir: -1 };
      if (E) render();
    }
  }
  try { location.hash = t; } catch (_) {}
}
$("#tabs").onclick = e => { const b = e.target.closest("button"); if (b) showTab(b.dataset.tab); };
const tabFromHash = () => showTab(["#iss", "#grp", "#fin"].includes(location.hash) ? location.hash.slice(1) : "earn");
window.addEventListener("hashchange", tabFromHash);
tabFromHash();

// ───────── 데이터 로드 (탭별로 따로: 한쪽이 없어도 다른 쪽은 표시) ─────────
const getJSON = u => fetch(u, { cache: "no-store" }).then(r => r.ok ? r.json() : Promise.reject(u));
const pU = getJSON("data/universe.json");
pU.then(u => { U = u; bindIssuers(); buildIssuers(); renderIssuers(); })
  .catch(() => { $("#istatus").textContent = "아직 발행사 목록이 없어요. (데이터 수집 중)"; });

const pF = getJSON("data/fs_index.json").then(f => f.companies).catch(() => ({})); // 없으면 빈칸
Promise.all([pU, getJSON("data/earnings.json"), pF])
  .then(([u, e, f]) => {
    U = u; E = e; F = f; NEW_FROM = newFrom(E.updated);
    // 데이터가 있는 분기만, 최신이 기본
    const ps = E.periods.filter(p => Object.values(E.companies).some(c => c.d[p]));
    $("#period").innerHTML = ps.slice().reverse().map(p => `<option>${p}</option>`).join("");
    state.period = ps[ps.length - 1];
    $("#updated").textContent = `· 마지막 수집 ${E.updated_at || E.updated} (평일 08·13·19시경 자동)`;
    bind(); build(); render();
  })
  .catch(() => { $("#status").textContent = "아직 수집된 데이터가 없어요. (Actions 에서 데이터 수집을 먼저 실행하세요)"; });

Promise.all([pU.catch(() => null), getJSON("data/earnings_sep.json")])
  .then(([u, s]) => {
    if (!s.groups) throw 0;
    U = U || u; S = s;
    for (const cc in S.companies) S.companies[cc] = { d: S.companies[cc] }; // 별도 파일은 {기업코드: 기간별 값} → 연결 파일과 같은 모양으로
    const ps = S.periods.filter(p => Object.values(S.companies).some(c => c.d[p] && c.d[p].rno));
    $("#gperiod").innerHTML = ps.slice().reverse().map(p => `<option>${p}</option>`).join("");
    gst.period = ps[ps.length - 1];
    const a = S.groups_asof || "";
    $("#gasof").textContent = a ? `(${a.slice(0, 4)}.${a.slice(4)} 기준)` : "";
    bindGroups(); buildGroups(); renderGroups();
  })
  .catch(() => { $("#gstatus").textContent = "아직 그룹 실적 데이터가 없어요."; });

// ── 엑셀 받기: 지금 보고 있는 표(탭·필터·정렬·분기/누적 그대로) ─────────────
function sheetFrom(table, bodyRows) {
  // 두 줄 머리(묶음 + 기간)를 한 줄로: '매출액(영업수익)(누적) 2026Q3'
  const grid = [];
  [...table.querySelectorAll(":scope > thead > tr")].forEach((tr, i) => {
    grid[i] = grid[i] || [];
    let j = 0;
    for (const th of tr.children) {
      while (grid[i][j] != null) j++;
      const t = th.textContent.replace(/[▲▼]/g, "").trim(), cs = +th.colSpan || 1, rs = +th.rowSpan || 1;
      for (let a = 0; a < rs; a++) for (let b = 0; b < cs; b++) (grid[i + a] = grid[i + a] || [])[j + b] = t;
      j += cs;
    }
  });
  const head = (grid[0] || []).map((_, j) => [...new Set(grid.map(r => r[j]))].filter(Boolean).join(" "));
  const val = (td, h) => {
    const c = td.cloneNode(true);
    c.querySelectorAll(".new").forEach(x => x.remove()); // N 표시는 빼고
    if (/링크/.test(h)) { const a = c.querySelector("a"); return a ? a.href : null; } // 공시 링크 → DART 주소
    const bs = c.querySelectorAll(".badge");
    if (bs.length) return [...bs].map(b => b.textContent.trim()).join(", "); // 발행: 회사채, CP
    const t = c.textContent.replace(/\s+/g, " ").trim();
    if (t === "" || t === "–") return null;
    if (/코드/.test(h) || /^\d{4}\.\d{1,2}$/.test(t)) return t; // 기업코드(앞자리 0)·'2026.09' 같은 기준월은 글자로
    let m = t.match(/^([+-]?[\d,]+(?:\.\d+)?)%$/);
    if (m) return { pct: +(+m[1].replace(/,/g, "") / 100).toFixed(6) };
    m = t.match(/^-?[\d,]+(?:\.\d+)?$/);
    if (m) return +t.replace(/,/g, "");
    return t;
  };
  const rows = bodyRows.map(tr => [...tr.children].map((td, j) => val(td, head[j])));
  const widths = head.map(h => /링크/.test(h) ? 30 : /회사명|그룹|기업명/.test(h) ? 22 : /발행|업권/.test(h) ? 14 : Math.max(9, Math.min(16, h.length * 1.6)));
  return { head, rows, widths };
}
function exportExcel() {
  const tab = ["#iss", "#grp", "#fin"].includes(location.hash) ? location.hash.slice(1) : "earn";
  const day = (E && E.updated ? E.updated : new Date().toISOString()).slice(0, 10).replace(/-/g, "");
  let sh, name, title;
  if (tab === "earn" || tab === "fin") {
    if (!LAST) return;
    const t = document.createElement("table");
    t.innerHTML = `<thead>${$("#tbl thead").innerHTML}</thead><tbody>${LAST.rows.map(LAST.rowHtml).join("")}</tbody>`;
    sh = sheetFrom(t, [...t.querySelectorAll("tbody > tr.row")]);
    const lab = { all: "전체", issuer: "회사채CP발행사", listed: "상장사", "unlisted-issuer": "비상장발행사" }[state.group];
    title = tab === "fin" ? "분기실적(금융사)" : "분기실적";
    name = `${title}_${state.period}${state.mode === "c" ? "누적" : "분기"}_${lab}`;
  } else if (tab === "grp") {
    sh = sheetFrom($("#gtbl"), [...$("#gtbl").querySelectorAll(":scope > tbody > tr.row")]);
    title = "그룹실적";
    name = `${title}_${gst.period}${gst.mode === "c" ? "누적" : "분기"}`;
  } else {
    const t = $("#itbl");
    sh = sheetFrom(t, [...t.querySelectorAll(":scope > tbody > tr")]);
    const f = t.querySelector("tfoot tr");
    if (f) { // 합계 줄: 앞 4칸을 묶은 칸 → 첫 칸에만
      const cells = [...f.children], tot = [cells[0].textContent.trim(), null, null, null];
      cells.slice(1).forEach(td => tot.push(+td.textContent.replace(/,/g, "") || null));
      sh.rows.push(tot);
    }
    title = "발행사리스트";
    name = title;
  }
  saveXlsx(`EarningWatch_${name}_${day}.xlsx`, title, sh.head, sh.rows, sh.widths);
}
document.addEventListener("click", e => { if (e.target.closest(".xlbtn")) exportExcel(); });
