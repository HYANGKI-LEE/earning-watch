"""분기 실적 수집 (DART 다중회사 주요계정 fnlttMultiAcnt).

대상: data/universe.json 의 전체 기업 (최근 12개월 정기공시 제출 기업)
기간: 최근 6개 분기 (YoY·QoQ 계산용)
손익은 '분기 단독' 값으로 저장 (4Q = 연간 − 3Q 누적).
과거 분기 값은 '재작성' 숫자 우선: 1년 뒤 같은 분기 보고서의 비교(전기) 열이 있으면 그 값으로 덮어쓴다
(중단영업·회계변경 등으로 회사가 다시 계산한 숫자 — 보고서 화면의 전년 열과 같음).
그래서 YoY = 이번 보고서의 당기 ÷ 같은 보고서의 전기 가 되고, 화면 범위 1년 전 분기도 비교 열로 채워진다.

결과: data/earnings.json
      data/earnings_sep.json — 공정위 기업집단 소속회사의 '별도' 실적 (그룹 합산용, 같은 응답에서 저장 → 추가 호출 없음)
"""
from __future__ import annotations

import os
import re
import sys
import traceback
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime

import dart
import prelim

WORKERS = int(os.environ.get("DART_WORKERS", "10"))

# 분기 번호 → reprt_code
Q_CODE = {1: "11013", 2: "11012", 3: "11014", 4: "11011"}
FLOW = ("rev", "op", "ni")      # 손익(기간) 항목
STOCK = ("asset", "liab", "eq")  # 재무상태(시점) 항목

ALIAS = {
    "매출액": "rev", "수익": "rev", "영업수익": "rev", "매출": "rev",
    "영업이익": "op",
    "당기순이익": "ni", "분기순이익": "ni", "반기순이익": "ni",
    "자산총계": "asset", "부채총계": "liab", "자본총계": "eq",
}


def norm(name: str) -> str | None:
    s = re.sub(r"\(.*?\)", "", name or "").replace(" ", "")
    return ALIAS.get(s)


def recent_quarters(n: int = 6, today: date | None = None) -> list[tuple[int, int]]:
    """공시 시점 기준 최근 n개 분기 [(연도, 분기)] 과거→최신.
    분기보고서 마감(45일)·사업보고서(90일)를 감안해 '이미 공시가 시작된' 분기까지."""
    t = today or date.today()
    # 분기 종료 후 약 30일이 지나면 그 분기를 최신으로 본다 (잠정 공시 반영)
    y, m = t.year, t.month
    q = (m - 2) // 3  # 11월 → 3Q, 2월 → 4Q(전년), 5월 → 1Q, 8월 → 2Q
    if q <= 0:
        y, q = y - 1, 4 + q
    out = []
    for _ in range(n):
        out.append((y, q))
        q -= 1
        if q == 0:
            y, q = y - 1, 4
    return out[::-1]


def fetch_period(codes: list[str], year: int, q: int) -> dict[str, dict]:
    """한 분기의 모든 대상 기업 주요계정 → {corp_code: {CFS: {...}, OFS: {...}, rcept_no}}"""
    res: dict[str, dict] = {}
    chunks = [codes[i:i + 100] for i in range(0, len(codes), 100)]

    skipped = [0]

    def get(chunk):
        if skipped[0] >= 20:
            # 건너뛴 회사가 많으면 특정 회사 문제가 아니라 API 장애 → 분할 재시도 중단(호출 폭증 방지)
            raise RuntimeError(f"{year}Q{q}: 실패가 너무 많아 이 분기는 중단")
        try:
            return dart.call("fnlttMultiAcnt.json", corp_code=",".join(chunk),
                             bsns_year=str(year), reprt_code=Q_CODE[q]).get("list", [])
        except dart.DartLimitError:
            raise  # 키·한도 오류는 전체 중단
        except Exception as e:
            # 묶음 하나가 실패해도 전체를 멈추지 않는다: 반으로 나눠 재시도 → 문제 회사만 건너뜀
            if len(chunk) == 1:
                skipped[0] += 1
                print(f"  건너뜀 {chunk[0]} {year}Q{q}: {e}", flush=True)
                return []
            m = len(chunk) // 2
            return get(chunk[:m]) + get(chunk[m:])

    # 100개사 묶음 호출을 병렬로 (전체 속도는 dart.RATE 로 제한)
    with ThreadPoolExecutor(WORKERS) as ex:
        results = list(ex.map(get, chunks))
    for rows in results:
        for r in rows:
            key = norm(r.get("account_nm", ""))
            if not key:
                continue
            c = res.setdefault(r["corp_code"], {"rcept_no": r.get("rcept_no", "")})
            fs = c.setdefault(r.get("fs_div", "OFS"), {})
            if key in fs:  # 같은 계정 중복 시 첫 값 유지
                continue
            fs[key] = {
                "amt": dart.to_num(r.get("thstrm_amount")),
                "add": dart.to_num(r.get("thstrm_add_amount")),
                "frm": dart.to_num(r.get("frmtrm_amount")),       # 전기 (손익: 전년 같은 분기 3개월·사업보고서는 전년 연간 / 재무상태: 전년 말)
                "fadd": dart.to_num(r.get("frmtrm_add_amount")),  # 전기 누적
            }
    return res


def restated(raw: dict, cc: str, fsd: str) -> dict[str, dict]:
    """각 보고서의 비교(전기) 열 → {전년 기간: 값} — 회사가 재작성한 과거 숫자"""
    R: dict[str, dict] = {}
    for (y, q) in sorted(raw):           # 과거 → 최신 (같은 대상은 나중 보고서가 덮어씀)
        fs = raw[(y, q)].get(cc, {}).get(fsd)
        if not fs:
            continue
        r = R.setdefault(f"{y - 1}Q{q}", {})
        for k in FLOW:
            e = fs.get(k)
            if not e:
                continue
            frm, fadd = e.get("frm"), e.get("fadd")
            if q == 4:  # 사업보고서 전기 = 전년 연간 → 4Q 단독 = 전년 연간 − (올해 3Q 보고서의 전년 3Q 누적)
                if frm is not None:
                    r["c" + k] = frm
                    c3 = raw.get((y, 3), {}).get(cc, {}).get(fsd, {}).get(k, {}).get("fadd")
                    if c3 is not None:
                        r[k] = frm - c3
            else:
                if frm is not None:
                    r[k] = frm
                c = fadd if fadd is not None else (frm if q == 1 else None)
                if c is not None:
                    r["c" + k] = c
        # 재무상태 비교 열은 '전년 말' → 전년 4Q 값 (그해 가장 늦은 보고서 기준)
        pe = R.setdefault(f"{y - 1}Q4", {})
        for k in STOCK:
            e = fs.get(k)
            if e and e.get("frm") is not None:
                pe[k] = e["frm"]
    return {p: r for p, r in R.items() if r}


def build(raw: dict, cc: str, fsd: str) -> dict[str, dict]:
    """한 회사의 기간별 값 {'2026Q3': {...}} — fsd: CFS(연결) / OFS(별도)"""
    d = {}
    for (y, q), per in raw.items():
        c = per.get(cc)
        if not c or fsd not in c:
            continue
        fs = c[fsd]
        v = {"dt": c["rcept_no"][:8], "rno": c["rcept_no"]}  # rno: DART 보고서 링크용
        for k in FLOW:
            if k not in fs:
                continue
            amt, add = fs[k]["amt"], fs[k]["add"]
            if q == 4:
                # 사업보고서는 연간값 → 3Q 누적을 빼서 4Q 단독
                prev = raw.get((y, 3), {}).get(cc, {}).get(fsd, {}).get(k, {})
                cum3 = prev.get("add") if prev else None
                v[k] = amt - cum3 if (amt is not None and cum3 is not None) else None
                v["c" + k] = amt
            else:
                v[k] = amt
                v["c" + k] = add if add is not None else (amt if q == 1 else None)
        for k in STOCK:
            if k in fs:
                v[k] = fs[k]["amt"]
        d[f"{y}Q{q}"] = v
    # 재작성 숫자로 덮어쓰기 (원래 숫자와 다르면 rs=1 표시). 화면 범위 밖 전년 분기는 비교용으로만 저장
    for p, r in restated(raw, cc, fsd).items():
        if p in d:
            if any(d[p].get(k) is None or abs(d[p][k] - x) > 0.5 for k, x in r.items()):
                d[p]["rs"] = 1
            d[p].update(r)
        else:
            d[p] = r
    d = dict(sorted(d.items()))
    return d


def group_map() -> dict[str, dict]:
    """공정위 기업집단 → DART 기업코드 (법인등록번호로 연결, 화면의 그룹 탭용)
    {그룹명: {n: 공정위 소속회사 수, a: 공정위 자산총액 합(백만원), nf: 금융보험업 제외, m: [[기업코드, 금융보험업 1/0, 자산총액(백만원)]]}}"""
    G = dart.load_json("groups.json", {"groups": {}})["groups"]
    C = dart.load_json("company.json", {"companies": {}})["companies"]
    by_jur = {re.sub(r"\D", "", v.get("jurir_no", "")): cc for cc, v in C.items() if v.get("jurir_no")}
    out = {}
    for g, ms in G.items():
        m = [[by_jur[j], int(kind == "금융보험업"), a or 0] for _, jr, kind, a in ms if (j := re.sub(r"\D", "", jr or "")) in by_jur]
        out[g] = {"n": len(ms), "a": sum(x[3] or 0 for x in ms),
                  "nf": sum(x[3] or 0 for x in ms if x[2] != "금융보험업"), "m": m}  # nf: 금융보험업 제외 자산 (순위용)
    return out


def group_corps(gm: dict | None = None) -> list[str]:
    """공정위 기업집단 소속회사 중 DART 기업코드가 있는 회사"""
    gm = gm if gm is not None else group_map()
    return sorted({x[0] for g in gm.values() for x in g["m"]})


SPAC = re.compile(r"스팩|기업인수목적")
FIN_HOLD = re.compile(r"금융지주|^신한지주$|^KB금융$")
VC = re.compile(r"기술투자|벤처투자|창업투자|IB투자|인베스트먼트$|캐피탈$|벤처스$|파트너스$|^컴퍼니케이$")
NONFIN_64999 = {"HS효성", "한패스"}  # 업종코드는 금융이지만 일반 지주·송금 서비스


def sector(code: str, name: str) -> str | None:
    """금융사 업권 (화면 '분기 실적(금융사)' 탭). None = 일반 기업.
    bank 은행·금융지주 / life 생명보험 / nonlife 손해보험·재보험 / card 카드·캐피탈 / sec 증권 / etc 기타 금융"""
    if not code or SPAC.search(name):
        return None
    if code.startswith(("6412", "6413")):
        return "bank"
    if code in ("64992", "649"):  # 지주회사·기타 금융업: 금융지주·VC만 금융, 일반 지주는 그대로
        return "bank" if FIN_HOLD.search(name) else "etc" if VC.search(name) else None
    if code.startswith("6511"):
        return "life"
    if code.startswith(("6512", "652")):
        return "nonlife"
    if code.startswith("6491"):
        return "etc" if VC.search(name) and "캐피탈" not in name else "card"
    if code.startswith("66") and "증권" in name and "증권금융" not in name:
        return "sec"
    if code.startswith(("642", "64209", "6499", "64991", "64999", "66192", "66202")):
        return None if name in NONFIN_64999 else "etc"
    return None


def industry(c: dict) -> str:
    """DART 업종(KSIC) '대분류 › 중분류 › 세분류' — 화면 상세에 표시 (예: 제조업 › 자동차 및 트레일러 제조업 › 자동차 신품 부품 제조업)"""
    strip = lambda s: re.sub(r"^[A-Z0-9]+\.", "", s or "").strip()
    sec = strip(c.get("ind_sec"))
    sec = sec.replace(" ", "") if re.fullmatch(r"(\S )+\S", sec) else sec  # '제 조 업' → '제조업'
    parts = [sec, strip(c.get("ind_div")), (c.get("induty_name") or "").strip()]
    out = []
    for p in parts:
        if p and p not in out:
            out.append(p)
    return " › ".join(out)


def first_filed() -> dict[tuple[str, str], str]:
    """지난 수집 파일에 있던 (기업코드, 분기) → 최초 접수번호 (정정 공시 구분용)"""
    out: dict[tuple[str, str], str] = {}
    for name, get in (("earnings.json", lambda c: c.get("d", {})), ("earnings_sep.json", lambda c: c)):
        for cc, c in dart.load_json(name, {"companies": {}}).get("companies", {}).items():
            for p, v in get(c).items():
                r = v.get("r0") or v.get("rno")
                if r and (k := (cc, p)) and (k not in out or r < out[k]):
                    out[k] = r
    return out


def mark_amended(cc: str, d: dict, first: dict) -> None:
    """최초 보고서보다 나중 접수번호면 정정 공시 → r0 = 최초 접수번호 (화면: 공시일은 최초, '정정' 표시)"""
    for p, v in d.items():
        r0 = first.get((cc, p))
        if v.get("rno") and r0 and r0 < v["rno"]:
            v["r0"] = r0


def main() -> None:
    first = first_filed()
    uni = dart.load_json("universe.json", None)
    if not uni:
        raise SystemExit("data/universe.json 이 없어요. build_universe.py 를 먼저 실행하세요.")
    codes = sorted(uni["companies"])  # 발행사 리스트와 같은 전체 기업
    quarters = recent_quarters()
    print(f"대상 {len(codes):,}개, 분기 {quarters}")

    raw: dict[tuple[int, int], dict] = {}
    for n, (y, q) in enumerate(quarters, 1):
        try:
            raw[(y, q)] = fetch_period(codes, y, q)
        except dart.DartLimitError as e:
            print(f"중단: {e}", file=sys.stderr)
            break
        except Exception:
            # 한 분기 실패가 전체 실패로 번지지 않도록: 원인은 로그에 남기고 다음 분기로
            print(f"  {y}Q{q} 실패: {traceback.format_exc()}", file=sys.stderr, flush=True)
            continue
        print(f"  실적 {n}/{len(quarters)} ({n / len(quarters):.0%}) {y}Q{q}: "
              f"{len(raw[(y, q)]):,}개사", flush=True)
    if not raw:
        sys.exit(1)

    companies: dict[str, dict] = {}
    C = dart.load_json("company.json", {"companies": {}})["companies"]
    for cc in codes:
        # 연결(CFS) 우선, 없으면 별도(OFS) — 가장 최근 보고서 기준으로 기업 단위 통일
        # (분기마다 섞으면 YoY가 연결↔별도 비교가 됨. 자회사가 없어져 별도만 내기 시작한 회사도 최신 분기가 빠지지 않게)
        held = [p for p in raw if cc in raw[p]]
        if not held:
            continue
        fsd = "CFS" if "CFS" in raw[max(held)][cc] else "OFS"
        d = build(raw, cc, fsd)
        if d:
            mark_amended(cc, d, first)
            companies[cc] = {"fs": fsd, "d": d}
            if s := sector(C.get(cc, {}).get("induty_code", ""), uni["companies"][cc].get("name", "")):
                companies[cc]["sec"] = s
            if ind := industry(C.get(cc, {})):
                companies[cc]["ind"] = ind

    # 잠정실적(공정공시) — 정기보고서보다 먼저 나오는 숫자. 실패해도 실적 저장은 계속
    periods = [f"{y}Q{q}" for y, q in quarters]
    pre = dart.load_json("earnings.json", {}).get("prelim")
    try:
        pre = prelim.update(pre, set(codes), date.today().isoformat())
        pre["data"] = {cc: {p: v for p, v in per.items() if p in periods} for cc, per in pre["data"].items()}
        pre["data"] = {cc: per for cc, per in pre["data"].items() if per}
    except dart.DartLimitError:
        raise
    except Exception:
        print(f"잠정실적 실패(지난 값 유지): {traceback.format_exc()}", file=sys.stderr, flush=True)

    dart.save_json("earnings.json", {
        "updated": date.today().isoformat(),
        "updated_at": datetime.now().strftime("%Y-%m-%d %H:%M"),  # 수집 시각(KST, TZ=Asia/Seoul)
        "periods": periods,
        "companies": companies,
        "prelim": pre or {},
    }, compact=True)
    print(f"실적 저장: {len(companies):,}개사")

    # 그룹 합산용 별도 실적
    gm = group_map()
    sep = {cc: d for cc in group_corps(gm) if (d := build(raw, cc, "OFS"))}
    for cc, d in sep.items():
        mark_amended(cc, d, first)
    if sep:
        dart.save_json("earnings_sep.json", {
            "updated": date.today().isoformat(),
            "updated_at": datetime.now().strftime("%Y-%m-%d %H:%M"),
            "periods": [f"{y}Q{q}" for y, q in quarters],
            "companies": sep,
            "groups": gm,
            "groups_asof": dart.load_json("groups.json", {}).get("asof", ""),
        }, compact=True)
        print(f"별도 실적 저장: {len(sep):,}개사")


if __name__ == "__main__":
    main()
