"""장기 재무 DB (2015Q1~) — 연도별 SQLite 파일, GitHub Release 'db' 에 보관.

매일 밤 build-db.yml 이 Release 에서 파일을 내려받아 → 빈 곳만 채우고 → 바뀐 연도 파일만 다시 올린다.
DART 재무 API 는 2015년 이후 정기보고서부터 제공. 대상 회사 = data/universe.json (최근 12개월 정기공시 제출 기업).

파일: db/fin_<연도>.sqlite  (Release 에는 fin_<연도>.sqlite.gz)
  main     주요계정 (fnlttMultiAcnt, 100개사 묶음 호출) — 매출·영업이익·순이익·자산·부채·자본 등, 연결/별도 둘 다
           corp, y, q, fs(CFS/OFS), acct_nm, acct(정규화 키: rev/op/ni/asset/liab/eq, 그 외 NULL),
           amt(당기 3개월 또는 시점), add_amt(당기 누적), frm(전기), frm_add(전기 누적), rcept_no
  full     전체 재무제표 (fnlttSinglAcntAll, 회사·분기마다 1회) — 재무상태표·손익·포괄손익·현금흐름표 (자본변동표 제외)
           corp, y, q, fs, sj(BS/IS/CIS/CF), ord, acct_id, acct_nm, amt, add_amt, frm, frm_q, frm_add, rcept_no
           fs 는 그 보고서에 연결이 있으면 연결, 없으면 별도
  fetched  전체 재무제표 수집 기록 (corp, y, q, rcept_no, status ok/none, at) — 같은 접수번호는 다시 안 받음, 정정되면 다시 받음
  meta     주요계정 분기별 수집일
q: 1~4 (4 = 사업보고서, 금액은 연간). 분기 단독 4Q = 연간 − 3Q 누적 은 사용하는 쪽에서 계산.

환경변수: DB_MAX_CALLS (한 번 실행 호출 상한), DB_BUDGET_MIN (시간 예산, 분), DB_DIR (기본 db/)
"""
from __future__ import annotations

import os
import sqlite3
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime
from pathlib import Path

import dart
from fetch_earnings import Q_CODE, norm, recent_quarters

START = 2015
DB_DIR = Path(os.environ.get("DB_DIR", dart.ROOT / "db"))
MAX_CALLS = int(os.environ.get("DB_MAX_CALLS", "13000"))
BUDGET_MIN = float(os.environ.get("DB_BUDGET_MIN", "120"))
WORKERS = int(os.environ.get("DART_WORKERS", "10"))
REFRESH = 6          # 최근 6개 분기 주요계정은 매번 다시 받음 (정정·늦은 공시 반영)
SJ_KEEP = ("BS", "IS", "CIS", "CF")

SCHEMA = """
CREATE TABLE IF NOT EXISTS main (corp TEXT, y INT, q INT, fs TEXT, acct_nm TEXT, acct TEXT,
  amt REAL, add_amt REAL, frm REAL, frm_add REAL, rcept_no TEXT, PRIMARY KEY (corp, y, q, fs, acct_nm));
CREATE TABLE IF NOT EXISTS full (corp TEXT, y INT, q INT, fs TEXT, sj TEXT, ord INT, acct_id TEXT, acct_nm TEXT,
  amt REAL, add_amt REAL, frm REAL, frm_q REAL, frm_add REAL, rcept_no TEXT, PRIMARY KEY (corp, y, q, sj, ord));
CREATE TABLE IF NOT EXISTS fetched (corp TEXT, y INT, q INT, rcept_no TEXT, status TEXT, at TEXT, PRIMARY KEY (corp, y, q));
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE INDEX IF NOT EXISTS main_acct ON main (acct, y, q);
CREATE INDEX IF NOT EXISTS full_nm ON full (acct_nm, y, q);
"""

_conns: dict[int, sqlite3.Connection] = {}
changed: set[int] = set()


def db(y: int) -> sqlite3.Connection:
    if y not in _conns:
        DB_DIR.mkdir(parents=True, exist_ok=True)
        c = sqlite3.connect(DB_DIR / f"fin_{y}.sqlite")
        c.executescript(SCHEMA)
        _conns[y] = c
    return _conns[y]


def all_quarters() -> list[tuple[int, int]]:
    last = recent_quarters(1)[0]
    out, (y, q) = [], (START, 1)
    while (y, q) <= last:
        out.append((y, q))
        y, q = (y, q + 1) if q < 4 else (y + 1, 1)
    return out


class Budget:
    def __init__(self):
        self.calls, self.t0, self.stop = 0, time.monotonic(), None

    def ok(self) -> bool:
        if self.stop:
            return False
        if self.calls >= MAX_CALLS:
            self.stop = f"호출 상한 {MAX_CALLS:,}"
        elif time.monotonic() - self.t0 > BUDGET_MIN * 60:
            self.stop = f"시간 예산 {BUDGET_MIN:.0f}분"
        return not self.stop


def fetch_main(codes: list[str], y: int, q: int, B: Budget) -> int:
    """한 분기 주요계정 → main 테이블 (그 분기 행을 새로 바꿈). 반환: 회사 수"""
    chunks = [codes[i:i + 100] for i in range(0, len(codes), 100)]

    def get(ch):
        try:
            return dart.call("fnlttMultiAcnt.json", corp_code=",".join(ch), bsns_year=str(y),
                             reprt_code=Q_CODE[q]).get("list", [])
        except dart.DartLimitError:
            raise
        except Exception as e:  # 묶음 하나 실패 → 반씩 나눠 재시도, 끝까지 실패한 회사는 건너뜀
            if len(ch) == 1:
                print(f"  건너뜀 {ch[0]} {y}Q{q}: {e}", flush=True)
                return []
            m = len(ch) // 2
            return get(ch[:m]) + get(ch[m:])

    with ThreadPoolExecutor(WORKERS) as ex:
        res = list(ex.map(get, chunks))
    B.calls += len(chunks)
    rows = []
    for lst in res:
        for r in lst:
            rows.append((r["corp_code"], y, q, r.get("fs_div", "OFS"), (r.get("account_nm") or "").strip(),
                         norm(r.get("account_nm", "")), dart.to_num(r.get("thstrm_amount")),
                         dart.to_num(r.get("thstrm_add_amount")), dart.to_num(r.get("frmtrm_amount")),
                         dart.to_num(r.get("frmtrm_add_amount")), r.get("rcept_no", "")))
    c = db(y)
    with c:
        c.execute("DELETE FROM main WHERE y=? AND q=?", (y, q))
        c.executemany("INSERT OR IGNORE INTO main VALUES (?,?,?,?,?,?,?,?,?,?,?)", rows)
        c.execute("INSERT OR REPLACE INTO meta VALUES (?,?)", (f"main_{y}Q{q}", date.today().isoformat()))
    changed.add(y)
    return len({r[0] for r in rows})


def todo_full(quarters) -> list[tuple]:
    """주요계정에 보고서가 있는데 전체 재무제표를 아직 안 받은(또는 정정된) (corp, y, q, rcept_no, fs) — 최신 분기부터"""
    out = []
    for (y, q) in sorted(quarters, reverse=True):
        c = db(y)
        rep = c.execute("""SELECT corp, MAX(rcept_no), MAX(fs='CFS') FROM main WHERE y=? AND q=?
                           GROUP BY corp""", (y, q)).fetchall()
        done = {r[0]: r[1] for r in c.execute("SELECT corp, rcept_no FROM fetched WHERE y=? AND q=?", (y, q))}
        for corp, rno, has_cfs in rep:
            if done.get(corp) != rno:
                out.append((corp, y, q, rno, "CFS" if has_cfs else "OFS"))
    return out


def fetch_full(item) -> tuple:
    corp, y, q, rno, fs = item
    calls = 0
    for div in ([fs, "OFS"] if fs == "CFS" else [fs]):
        calls += 1
        rows = dart.call("fnlttSinglAcntAll.json", corp_code=corp, bsns_year=str(y),
                         reprt_code=Q_CODE[q], fs_div=div).get("list", [])
        if rows:
            return item, div, rows, calls
    return item, fs, [], calls


def save_full(item, div, rows) -> None:
    corp, y, q, rno, _ = item
    recs, n = [], {}
    for r in rows:
        sj = r.get("sj_div")
        if sj not in SJ_KEEP:
            continue
        n[sj] = n.get(sj, 0) + 1
        aid = r.get("account_id", "")
        recs.append((corp, y, q, div, sj, n[sj], "" if "표준계정코드" in aid else aid,
                     (r.get("account_nm") or "").strip(), dart.to_num(r.get("thstrm_amount")),
                     dart.to_num(r.get("thstrm_add_amount")), dart.to_num(r.get("frmtrm_amount")),
                     dart.to_num(r.get("frmtrm_q_amount")), dart.to_num(r.get("frmtrm_add_amount")),
                     r.get("rcept_no") or rno))
    c = db(y)
    c.execute("DELETE FROM full WHERE corp=? AND y=? AND q=?", (corp, y, q))
    c.executemany("INSERT OR REPLACE INTO full VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)", recs)
    c.execute("INSERT OR REPLACE INTO fetched VALUES (?,?,?,?,?,?)",
              (corp, y, q, rno, "ok" if recs else "none", datetime.now().strftime("%Y-%m-%d %H:%M")))
    changed.add(y)


def main() -> None:
    uni = dart.load_json("universe.json", None)
    if not uni:
        raise SystemExit("data/universe.json 이 없어요.")
    codes = sorted(uni["companies"])
    qs = all_quarters()
    B = Budget()
    print(f"대상 {len(codes):,}개사, {qs[0][0]}Q{qs[0][1]}~{qs[-1][0]}Q{qs[-1][1]} ({len(qs)}개 분기), "
          f"호출 상한 {MAX_CALLS:,} / {BUDGET_MIN:.0f}분", flush=True)

    # 1) 주요계정: 아직 없는 분기 + 최근 REFRESH 개 분기
    recent = set(qs[-REFRESH:])
    try:
        for (y, q) in qs:
            have = db(y).execute("SELECT 1 FROM meta WHERE k=?", (f"main_{y}Q{q}",)).fetchone()
            if have and (y, q) not in recent:
                continue
            if not B.ok():
                break
            n = fetch_main(codes, y, q, B)
            print(f"  주요계정 {y}Q{q}: {n:,}개사", flush=True)

        # 2) 전체 재무제표: 빈 곳만, 예산 안에서
        todo = todo_full(qs)
        print(f"전체 재무제표 남은 건수 {len(todo):,}", flush=True)
        done = 0
        with ThreadPoolExecutor(WORKERS) as ex:
            it = iter(todo)
            futs = set()
            while True:
                while B.ok() and len(futs) < WORKERS * 2:
                    nxt = next(it, None)
                    if nxt is None:
                        break
                    B.calls += 1  # 대략치 (연결 없을 때 별도 재시도분은 끝난 뒤 더함)
                    futs.add(ex.submit(fetch_full, nxt))
                if not futs:
                    break
                fut = next(as_completed(futs))
                futs.discard(fut)
                try:
                    item, div, rows, calls = fut.result()
                except dart.DartLimitError:
                    raise
                except Exception as e:
                    print(f"  실패 {e}", flush=True)
                    continue
                B.calls += calls - 1
                save_full(item, div, rows)
                done += 1
                if done % 500 == 0:
                    for c in _conns.values():
                        c.commit()
                    print(f"  전체 재무제표 {done:,}/{len(todo):,} (호출 {B.calls:,})", flush=True)
        print(f"전체 재무제표 {done:,}건 저장, 남은 {len(todo) - done:,}건", flush=True)
    except dart.DartLimitError as e:
        print(f"중단(한도): {e}", file=sys.stderr, flush=True)
    finally:
        for c in _conns.values():
            c.commit()
        if B.stop:
            print(f"이번 실행 종료: {B.stop} — 다음 실행에서 이어서", flush=True)
        # 현황 요약 + 바뀐 연도 목록 (워크플로가 이 파일만 다시 올림)
        for y in sorted(_conns):
            c = _conns[y]
            m = c.execute("SELECT q, COUNT(DISTINCT corp) FROM main GROUP BY q").fetchall()
            f = c.execute("SELECT q, SUM(status='ok'), SUM(status='none') FROM fetched GROUP BY q").fetchall()
            print(f"  {y}: 주요계정 {dict(m)} / 전체 재무제표 ok·none {[(a, b, d) for a, b, d in f]}")
        for c in _conns.values():
            c.close()
        (DB_DIR / "changed.txt").write_text("\n".join(str(y) for y in sorted(changed)), encoding="utf-8")


if __name__ == "__main__":
    main()
