"""장기 DB(db/fin_<연도>.sqlite)의 주요계정 → 회사별 과거 실적 파일 data/hist/<기업코드>.json

화면에서 회사를 펼칠 때 그 회사 파일만 불러와 최근 20개 분기 표·차트를 그린다 (최근 6개 분기는 earnings.json 이 우선).
분기 계산은 fetch_earnings.build 와 같음: 4Q 단독 = 연간 − 3Q 누적, 이후 보고서가 재작성한 과거 숫자 우선(rs=1).

파일: {"CFS": {"2015Q4": [rev, op, ni, crev, cop, cni, asset, liab, eq, rs], ...}, "OFS": {...}, "dep": {"2024Q1": 23.4, ...}}
  금액은 백만원 정수(파일 크기 줄이기), 없으면 null, rs 는 재작성 여부(0/1). 바뀐 파일만 다시 씀.
  dep = 분기별 차입금의존도(%) — DB full(전체 재무제표)의 재무상태표로 fetch_fs.summarize 와 같은 규칙. 받은 분기만.
"""
from __future__ import annotations

import json
import os
import sqlite3
import sys
from pathlib import Path

import dart
from fetch_earnings import build
from fetch_fs import summarize

DB_DIR = Path(os.environ.get("DB_DIR", dart.ROOT / "db"))
OUT = dart.ROOT / "data" / "hist"
KEYS = ("rev", "op", "ni", "crev", "cop", "cni", "asset", "liab", "eq")


def load_raw() -> dict:
    """DB main 표 → fetch_earnings.build 가 받는 모양 {(연도, 분기): {기업코드: {rcept_no, CFS: {계정: {amt, add, frm, fadd}}}}}"""
    raw: dict = {}
    files = sorted(DB_DIR.glob("fin_*.sqlite"))
    if not files:
        raise SystemExit(f"{DB_DIR} 에 DB 파일이 없어요.")
    for f in files:
        c = sqlite3.connect(f)
        rows = c.execute("SELECT corp, y, q, fs, acct, amt, add_amt, frm, frm_add, rcept_no FROM main "
                         "WHERE acct IS NOT NULL ORDER BY rowid")
        for corp, y, q, fs, acct, amt, add, frm, fadd, rno in rows:
            cc = raw.setdefault((y, q), {}).setdefault(corp, {"rcept_no": rno or ""})
            d = cc.setdefault(fs, {})
            if acct not in d:  # 같은 계정 중복 시 첫 값 (수집과 같은 규칙)
                d[acct] = {"amt": amt, "add": add, "frm": frm, "fadd": fadd}
        c.close()
    return raw


def load_dep() -> dict:
    """DB full 재무상태표 → {기업코드: {"2024Q1": 차입금의존도%}}"""
    bs: dict = {}
    for f in sorted(DB_DIR.glob("fin_*.sqlite")):
        c = sqlite3.connect(f)
        for corp, y, q, nm, amt in c.execute("SELECT corp, y, q, acct_nm, amt FROM full WHERE sj='BS' ORDER BY corp, y, q, ord"):
            bs.setdefault(corp, {}).setdefault(f"{y}Q{q}", []).append(["", nm, amt])
        c.close()
    out: dict = {}
    for corp, per in bs.items():
        d = {p: summarize({"BS": rows})["dep"] for p, rows in per.items()}
        d = {p: v for p, v in sorted(d.items()) if v is not None}
        if d:
            out[corp] = d
    return out


def mil(x):
    return None if x is None else round(x / 1e6)


def main() -> None:
    raw = load_raw()
    dep = load_dep()
    corps = sorted({cc for per in raw.values() for cc in per} | set(dep))
    OUT.mkdir(parents=True, exist_ok=True)
    n_new = n_same = 0
    for cc in corps:
        out = {}
        for fsd in ("CFS", "OFS"):
            d = build(raw, cc, fsd)
            q = {p: [mil(v.get(k)) for k in KEYS] + [1 if v.get("rs") else 0] for p, v in d.items()
                 if any(v.get(k) is not None for k in KEYS)}
            if q:
                out[fsd] = q
        if cc in dep:
            out["dep"] = dep[cc]
        if not out:
            continue
        txt = json.dumps(out, ensure_ascii=False, separators=(",", ":"))
        f = OUT / f"{cc}.json"
        if f.exists() and f.read_text(encoding="utf-8") == txt:
            n_same += 1
            continue
        f.write_text(txt, encoding="utf-8")
        n_new += 1
    print(f"과거 실적 파일: {len(corps):,}개사 중 새로 씀 {n_new:,} · 그대로 {n_same:,} · 분기 {min(raw)}~{max(raw)} · 차입금의존도 {len(dep):,}개사", flush=True)


if __name__ == "__main__":
    sys.exit(main())
