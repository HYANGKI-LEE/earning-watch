"""잠정실적(영업(잠정)실적(공정공시)) 수집·해석.

- 목록: DART API list.json (거래소공시 I, 공정공시 I002) 에서 보고서명에 '영업(잠정)실적' 이 들어간 것.
  '(자회사의 주요경영사항)' 은 자회사 숫자라 제외. '연결재무제표기준' 이면 연결, 아니면 별도.
- 본문: DART 공시 뷰어(공개 웹, 키 불필요)의 표를 읽어 당해(3개월)·누계 실적을 꺼냄.
  표 단위(억원·조원·백만원·천원·원)를 원으로 환산.
"""
from __future__ import annotations

import re
import time
import urllib.request
from html.parser import HTMLParser

WEB = "https://dart.fss.or.kr"
UNIT = {"원": 1, "천원": 1e3, "백만원": 1e6, "억원": 1e8, "십억원": 1e9, "조원": 1e12}
ITEM = [  # (본문 행 이름 정규식, 키) — 위에서부터 먼저 맞는 것
    (re.compile(r"^(매출액|영업수익|수익\(매출액\)|매출|수익)"), "rev"),
    (re.compile(r"^영업이익"), "op"),
    (re.compile(r"^법인세"), "ebt"),
    (re.compile(r"^지배"), "nic"),          # 지배기업 소유주지분 순이익
    (re.compile(r"^(당기순이익|분기순이익|반기순이익|순이익)"), "ni"),
]


def _get(url: str, retries: int = 3) -> str:
    last = None
    for i in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 earning-watch"})
            with urllib.request.urlopen(req, timeout=30) as r:
                raw = r.read()
                ct = r.headers.get_content_charset() or ""
            for enc in ([ct] if ct else []) + ["utf-8", "cp949"]:
                try:
                    return raw.decode(enc)
                except (UnicodeDecodeError, LookupError):
                    continue
            return raw.decode("cp949", "replace")
        except Exception as e:
            last = e
            time.sleep(2 * (i + 1))
    raise RuntimeError(f"웹 요청 실패: {type(last).__name__}")


def doc_html(rno: str) -> str:
    """공시 본문 HTML (뷰어). 문서가 여러 개면 전부 이어붙임"""
    main = _get(f"{WEB}/dsaf001/main.do?rcpNo={rno}")
    docs = re.findall(r'viewDoc\("(\d+)",\s*"(\d+)",\s*"(\d+)",\s*"(\d+)",\s*"(\d+)",\s*"(\w+)"', main)
    if not docs:
        docs = [(rno, m[0], m[1], m[2], m[3], m[4]) for m in re.findall(
            r"node1\['dcmNo'\] = \"(\d+)\";\s*node1\['eleId'\] = \"(\d+)\";\s*node1\['offset'\] = \"(\d+)\";\s*"
            r"node1\['length'\] = \"(\d+)\";\s*node1\['dtd'\] = \"([^\"]+)\"", main)]
    out = []
    for r, d, e, o, ln, dtd in docs[:3]:
        out.append(_get(f"{WEB}/report/viewer.do?rcpNo={r}&dcmNo={d}&eleId={e}&offset={o}&length={ln}&dtd={dtd}"))
    return "\n".join(out)


class _Tables(HTMLParser):
    """HTML → 표 목록 [[행: [(셀텍스트, colspan, rowspan)]]]"""
    def __init__(self):
        super().__init__()
        self.tables, self._t, self._r, self._c, self._span = [], None, None, None, (1, 1)

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "table":
            self._t = []
        elif tag == "tr" and self._t is not None:
            self._r = []
        elif tag in ("td", "th") and self._r is not None:
            self._c = []
            self._span = (int(a.get("colspan") or 1), int(a.get("rowspan") or 1))

    def handle_endtag(self, tag):
        if tag in ("td", "th") and self._c is not None and self._r is not None:
            self._r.append((re.sub(r"\s+", " ", "".join(self._c)).strip(), *self._span))
            self._c = None
        elif tag == "tr" and self._r is not None and self._t is not None:
            self._t.append(self._r)
            self._r = None
        elif tag == "table" and self._t is not None:
            self.tables.append(self._t)
            self._t = None

    def handle_data(self, data):
        if self._c is not None:
            self._c.append(data)


def grid(rows) -> list[list[str]]:
    """rowspan/colspan 을 펼친 2차원 표"""
    out, carry = [], {}
    for row in rows:
        line, col, it = [], 0, iter(row)
        cell = next(it, None)
        while cell is not None or col in carry:
            if col in carry:
                txt, left = carry[col]
                line.append(txt)
                if left > 1:
                    carry[col] = (txt, left - 1)
                else:
                    del carry[col]
                col += 1
                continue
            txt, cs, rs = cell
            for k in range(cs):
                line.append(txt)
                if rs > 1:
                    carry[col + k] = (txt, rs - 1)
            col += cs
            cell = next(it, None)
        out.append(line)
    return out


def num(s: str) -> float | None:
    s = (s or "").replace(",", "").replace(" ", "")
    if s in ("", "-"):
        return None
    neg = s.startswith("(") and s.endswith(")") or s.startswith("△") or s.startswith("-")
    s = s.strip("()△-")
    try:
        return -float(s) if neg else float(s)
    except ValueError:
        return None


def parse(html: str) -> dict | None:
    """본문 → {start, end, unit, rev, op, ni, nic, crev, cop, cni, ...} (원 단위). 실적 표가 없으면 None.
    정정 공시는 '정정 전·후' 비교 표 뒤에 정정 후 본문이 오므로 마지막 실적 표를 쓴다."""
    p = _Tables()
    p.feed(html)
    period, best = None, None
    for t in p.tables:
        g = grid(t)
        flat = " ".join(" ".join(r) for r in g)
        if "당기실적" in flat and period is None or ("당기실적" in flat and "~" in flat and "당해실적" not in flat):
            for r in g:
                if r and r[0].replace(" ", "").startswith("당기실적"):
                    ds = re.findall(r"\d{4}-\d{2}-\d{2}", " ".join(r))
                    if len(ds) >= 2:
                        period = (ds[0], ds[1])
        if "당해실적" not in flat:
            continue
        m = re.search(r"단위\s*[:：]\s*(십억원|백만원|천원|억원|조원|원)", flat)
        unit = UNIT[m.group(1)] if m else None
        vals: dict[str, float | None] = {}
        for r in g:
            if len(r) < 3:
                continue
            name, kind = r[0].replace(" ", ""), r[1].replace(" ", "")
            if kind not in ("당해실적", "누계실적"):
                continue
            key = next((k for rx, k in ITEM if rx.search(name)), None)
            if not key:
                continue
            v = num(r[2])
            if v is not None and unit:
                vals[("" if kind == "당해실적" else "c") + key] = v * unit
        if unit and vals:
            best = {"unit": m.group(1), **vals}
    if not best:
        return None
    if period:
        best["start"], best["end"] = period
    return best


def quarter_of(start: str, end: str) -> str | None:
    """당기 기간이 달력 분기(3개월)이면 '2026Q3', 아니면 None (월별 실적 등 제외)"""
    if not (start and end):
        return None
    y, m1, m2 = int(end[:4]), int(start[5:7]), int(end[5:7])
    if start[:4] != end[:4] or m2 - m1 != 2 or m2 % 3 or start[8:10] != "01":
        return None
    return f"{y}Q{m2 // 3}"


def _score(v: dict) -> tuple:
    """같은 회사·분기·연결/별도의 잠정 공시가 여러 개일 때 고르는 기준:
    순이익까지 있는 것 > 단위가 작은(정밀한) 것 > 나중 접수 — 조원 단위로 반올림한 예고성 공시의 정정본이
    더 나중에 접수돼도 억원 단위 본 공시를 덮어쓰지 않게"""
    return ("ni" in v, -UNIT.get(v.get("unit", ""), 1e12), v["rno"])


def update(state: dict | None, codes: set[str], today: str, days: int = 100) -> dict:
    """잠정실적 갱신. state = 지난 결과 {checked, skip: [접수번호], data: {기업코드: {분기: {fs: 값}}}}
    목록은 지난 확인일 3일 전부터(처음엔 days 일 전부터) 오늘까지, 본문은 처음 보는 공시만 읽는다."""
    import dart
    from datetime import date, timedelta

    st = state or {}
    data: dict = st.get("data", {})
    skip: set = set(st.get("skip", []))
    seen = {v[fs]["rno"] for per in data.values() for v in per.values() for fs in v} | skip
    t = date.fromisoformat(today)
    start = date.fromisoformat(st["checked"]) - timedelta(days=3) if st.get("checked") else t - timedelta(days=days)

    found = []
    s = start
    while s <= t:  # 회사 지정 없는 검색은 기간 3개월 제한 → 30일씩
        e = min(s + timedelta(days=29), t)
        page = 1
        while True:
            res = dart.call("list.json", bgn_de=s.strftime("%Y%m%d"), end_de=e.strftime("%Y%m%d"),
                            pblntf_ty="I", pblntf_detail_ty="I002", page_no=str(page), page_count="100")
            for r in res.get("list", []):
                nm = r.get("report_nm", "")
                if ("영업(잠정)실적" in nm and "자회사" not in nm and r.get("corp_code") in codes
                        and r.get("rcept_no") not in seen):
                    seen.add(r["rcept_no"])
                    found.append(r)
            if page >= int(res.get("total_page") or 1):
                break
            page += 1
        s = e + timedelta(days=1)
    print(f"잠정실적 새 공시 {len(found):,}건 ({start}~{t})", flush=True)

    n_ok = 0
    for r in found:
        rno, cc, nm = r["rcept_no"], r["corp_code"], r["report_nm"]
        try:
            p = parse(doc_html(rno))
        except Exception as ex:
            print(f"  본문 실패 {rno}: {ex}", flush=True)
            continue  # 다음 실행에서 다시 시도
        q = quarter_of(p.get("start"), p.get("end")) if p else None
        if not q:
            skip.add(rno)  # 월별 실적·표 없음 등
            continue
        fs = "CFS" if "연결" in nm else "OFS"
        v = {"rno": rno, "dt": rno[:8], **{k: x for k, x in p.items() if k not in ("start", "end")}}
        cur = data.setdefault(cc, {}).setdefault(q, {}).get(fs)
        if not cur or _score(v) > _score(cur):
            data[cc][q][fs] = v
        else:
            skip.add(rno)
        n_ok += 1
        time.sleep(0.2)  # 공개 웹이라 천천히
    print(f"잠정실적 반영 {n_ok:,}건", flush=True)
    old = (t - timedelta(days=days + 30)).strftime("%Y%m%d")
    return {"checked": today, "skip": sorted(r for r in skip if r[:8] >= old), "data": data}
