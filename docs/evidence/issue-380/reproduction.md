# 実データ拡大検証の再現手順（#380）

本手順書では、既存の `samples.csv` から `summary.csv` をオフラインで再集計する方法と、原本アーカイブから再照合する任意手順をまとめる。調査時の実行環境は Python 3.12、NumPy 2.5.2、`pygrib` 2.1.8 である。

## 1. オフライン再集計（推奨）

再集計は空ディレクトリに `samples.csv` だけをコピーし、1 つ目の Python 例を保存して実行し `summary.csv` を生成する。外部サーバーへの再取得は不要である。

```python
import csv
from decimal import Decimal, ROUND_HALF_UP
import numpy as np
rows = list(csv.DictReader(open("samples.csv")))
assert len(rows)==1456 and len({(r["utc"], r["icao"]) for r in rows})==1456

def convert(pa):
    return Decimal(str(pa))*100/Decimal("3386.389")
def half(x):
    return int(x.quantize(Decimal(1), rounding=ROUND_HALF_UP))
def metrics(x):
    y = np.abs(x)
    return [np.mean(x), y.mean(), *np.percentile(y,[50,90,95,100],method="linear")]

cases = []
for r in rows:
    q = convert(int(r["q_hpa"])*100)
    for b in [0,6,24,72]:
        p = convert(r[f"pa{b}"])
        h = int(r["utc"][-2:]) + b
        a = int(r["a100"]) if r["a100"] else np.nan
        cases.append([float(p-q)/100, (half(p)-float(q))/100, (int(p)-float(q))/100,
                      10*(half(q)-half(p)), 10*(half(q)-int(p)), (half(p)-a)/100,
                      (int(p)-a)/100, float(p-convert(r["pa0"]))/100,
                      float(half(p)-p)/100, float(int(p)-p)/100, h, b])
raw, wx, floor, pa, pa_floor, wx_a, floor_a, run_diff, quant, trunc, lead, base = np.array(cases).T
def column(k):
    return np.repeat([r[k] for r in rows],4)
day, site = column("utc"), column("icao")
month = np.array([int(t[4:6]) for t in day])
main = np.char.startswith(day, "2026")
temp, ft = column("temp_c").astype(int), column("ft").astype(int)
wet = column("wx") != ""
kyushu = np.isin(site, "RJFM RJFK RJFU RJFT RJFG RJFO RJFS".split())
groups = {"all":main, "FH0":lead==0, "FH1-6":(base==0)&(lead>0),
          "FH6-12":base==6, "FH24-30":base==24, "FH72-78":base==72,
          "nonzero":lead>0, "kyushu":kyushu, "low":ft<=100, "high":ft>=1000,
          "wet":wet, "other":~wet, "cold":temp<=0, "hot":temp>=30}
for code in sorted(set(site)):
    groups[code] = site==code
for label, season in zip(["DJF","MAM","JJA","SON"],[[12,1,2],[3,4,5],[6,7,8],[9,10,11]]):
    groups[label] = np.isin(month,season)
    groups["RJAF-"+label] = groups[label] & (site=="RJAF")
for label, mask in list(groups.items()):
    groups[label] = mask & main
groups["extra-20250715"] = ~main
for b in (0,6,24,72):
    groups[f"kyushu-b{b}"] = main & kyushu & (base==b)
    groups[f"extra-kyushu-b{b}"] = ~main & kyushu & (base==b)
with open("summary.csv","w",newline="") as file:
    w = csv.writer(file, lineterminator="\n")
    w.writerow("group,comparison,unit,n,bias,mae,abs_p50,abs_p90,abs_p95,abs_max".split(","))
    def emit(label, name, values, mask, unit="inHg"):
        w.writerow([label,name,unit,int(mask.sum()),*[f"{v:.6f}" for v in metrics(values[mask])]])
    for label, mask in groups.items():
        for name, values in [("half_up-Q",wx),("floor-Q",floor),("raw-Q",raw)]:
            emit(label,name,values,mask)
        emit(label,"PA_half_up-Q",pa,mask,"ft")
        emit(label,"PA_floor-Q",pa_floor,mask,"ft")
    for name, values in [("half_up-raw",quant),("floor-raw",trunc),
                         ("half_up-Qmid",wx-0.5/33.86389),("floor-Qmid",floor-0.5/33.86389)]:
        emit("all",name,values,main)
    for b in (6,24,72):
        emit(f"b{b}","raw-b0",run_diff,main & (base==b))
    for year, mask in [("2026",main),("2025",~main)]:
        for name, values in [("half_up-A",wx_a),("floor-A",floor_a)]:
            emit(year,name,values,mask & np.isfinite(values))
for mask in [main, main & (site=="RJAF")]:
    print(mask.sum(), ((np.abs(pa)>=100)&mask).sum(), ((np.abs(wx)>=0.16)&mask).sum(),
          ((pa_floor-pa==10)&mask).sum())
    for values in (wx,raw):
        i = np.argmax(np.where(mask,abs(values),-1))
        print(day[i],site[i],lead[i],values[i],pa[i])
```

## 2. 原本からの再抽出と照合（任意）

既存の保存データを優先し、無差別な再取得は行わない。再抽出を行う場合は別の空ディレクトリを作成し、`data/reference/default/airports.csv` を `airports.csv` として配置する。

### 入手先とファイル配置

- METAR 観測（IEM）
  - 取得元は [IEM](https://mesonet.agron.iastate.edu/request/download.phtml?network=JP__ASOS) とする。
  - 対象 16 空港の `station`、`data=metar`、`tz=Etc/UTC`、`format=onlycomma`、`latlon=no`、`elev=no`、`report_type=3` を指定する。
  - 2026 年各月と 2025 年 7 月の 15〜16 日（終端除外）で取得し、2026 年 7 月のみ 14〜17 日から 15 日の観測だけを採用する。保存名は `YYYYMMDD.csv` とする。
- MSM 原本（RISH）
  - 取得元は [RISH](https://database.rish.kyoto-u.ac.jp/arch/jmadata/data/gpv/original/) 配下の `YYYY/MM/DD/Z__C_RJTD_YYYYMMDDhh0000_MSM_GPV_Rjp_Lsurf_FHxx-yy_grib2.bin` とする。日付ディレクトリとファイル名先頭は初期時刻の日付である。
  - 予報時間ファイルの区分は `b=0` と `b=6` が `00-15`、`b=24` が `16-33`、`b=72` が `52-78` である。有効日の `YYYYMMDD-b.grb` として配置する。
  - 今回の調査では全量再取得を避け、HTTP Range で必要な面の第 4〜7 節と共通ヘッダのみを取得し、時刻・Run・格子・要素を検証した。原本丸ごとのファイルでも同じ抽出例を使用できる。

### 照合方法

IEM CSV は各日 16 地点分とし、IEM 側の変更で完全再現できない場合や抽出で不一致が出た場合は、元の CSV と別観測を混在させない。2026 年主検証と別年の補足を合わせた 5,824 組では、2 軸独立の線形補間でも四捨五入と切捨ての各整数が一致した。調査例の再実行では、両 CSV が元の集計と SHA256 で一致した。

空港座標の周辺 4 格子で双線形補間した MSLP（Pa）を抽出し、九州 WX 式（`Pa ÷ 3386.389` を `0.01 inHg` まで `ROUND_HALF_UP`）で丸める。これを同時刻（00〜06 UTC 正時）の METAR Q 群（`hPa ÷ 33.86389`、inHg 端数保持）と空港・UTC 時刻ペアで照合する。国内記事の A 群は別集計とする。

```python
import csv, re
from datetime import datetime, timedelta
import numpy as np
import pygrib

sites = "RJAF RJFM RJFK RJFT RJFO RJFS RJFU RJFG RJSF RJOA RJTT RJBB RJOB RJCC ROAH RJEC".split()
airports = {r["icao"]:r for r in csv.DictReader(open("airports.csv"))}
def sample(grid, code):
    a = airports[code]
    y = (47.6 - float(a["latitude_deg"])) * 20
    x = (float(a["longitude_deg"]) - 120) * 16
    i, j = int(y), int(x)
    f, g = y-i, x-j
    v = grid[i:i+2, j:j+2]
    assert v.shape == (2, 2) and np.isfinite(v).all()
    return float(np.array([1-f, f]) @ v @ np.array([1-g, g]))

def read_grid(path, run, times):
    out = {}
    with pygrib.open(str(path)) as messages:
        for m in messages:
            if (m.discipline,m.parameterCategory,m.parameterNumber,m.typeOfLevel) != (0,3,1,"meanSea"):
                continue
            assert m.units == "Pa" and m.analDate == run
            if m.validDate not in times:
                continue
            assert m.validDate == run + timedelta(hours=m.forecastTime) and m.validDate not in out
            lat, lon = m.latlons()
            assert np.allclose(lat,47.6-np.arange(505)[:,None]/20,rtol=0,atol=1e-8)
            assert np.allclose(lon,120+np.arange(481)/16,rtol=0,atol=1e-8)
            out[m.validDate] = np.ma.asarray(m.values,dtype=float).filled(np.nan)
    assert set(out) == set(times)
    return out

def reports(path, times):
    obs = {}
    for r in csv.DictReader(open(path)):
        t = datetime.strptime(r["valid"],"%Y-%m-%d %H:%M")
        k = r["station"]
        if t not in times or k not in sites:
            continue
        report = r["metar"]
        assert (k,t) not in obs and k in report.split() and t.strftime("%d%H%MZ") in report.split()
        q = re.search(r"\bQ(\d{4})\b",report)
        a = re.search(r"\bA([23]\d{3})\b",report.partition(" RMK ")[2])
        temp = re.search(r"\b(M?\d\d)/",report)
        weather = re.findall(r"(?:^| )([+-]?(?:SH|TS|FZ)?(?:RA|SN|DZ|SG|GR|GS|PL)+)(?= |$)",report.split(" RMK ")[0].split(" TEMPO ")[0].split(" BECMG ")[0])
        obs[k,t] = (int(q[1]), a[1] if a else "", int(temp[1].replace("M","-")), "|".join(weather))
    return obs

with open("samples.csv","w",newline="") as file:
    w = csv.writer(file,lineterminator="\n")
    w.writerow("utc,icao,ft,q_hpa,a100,temp_c,wx,pa0,pa6,pa24,pa72".split(","))
    for day in ["20250715"] + [f"2026{m:02}15" for m in range(1,13)]:
        t0 = datetime.strptime(day,"%Y%m%d")
        times = [t0+timedelta(hours=h) for h in range(7)]
        obs = reports(day+".csv",times)
        runs = [read_grid(f"{day}-{b}.grb",t0-timedelta(hours=b),times) for b in (0,6,24,72)]
        for t in times:
            for k in sites:
                assert (k,t) in obs
                w.writerow([t.strftime("%Y%m%d%H"),k,airports[k]["elevation_ft_msl"],*obs[k,t],
                            *(format(sample(run[t],k),".8f") for run in runs)])
```

## 3. 前提・条件と再現限界

- MSM は気象庁作成・京都大学生存圏研究所（RISH）提供であり、IEM は観測アーカイブであって実運航用ではない。
- 九州 WX（`surface.py`・`forecast.py`）の算出方式を再現した。W&B Web が使う実配信 JSON は未検証である。九州 7 空港以外の 9 空港は方式のみを適用した。
- 対象は 2026 年各月 15 日の 00〜06 UTC（JST 09〜15 時）に限定される。夜間は含まず、通年の最悪値は保証できない。別日 2025-07-15（448 対）は A 群補足の参考値であり主集計外である。
- `FH0` は解析値であり実運用の予報ではない。配信遅延により `+1h` 等の短い予報時間も必ず利用できるとは限らない。同一観測を 4 Run で参照しているため、各対は独立試行ではない。
- 旧 4 空港の単発事例および `tests/fixtures/msm-portable` を用いた既存 API 確認（40 件・丸め前対 Q MAE `0.0280 inHg`）はいずれも主集計外である。
- 外部アーカイブの公開状態や URL 構造は将来変更される可能性がある。

## 4. データ列と集計行の構成

### `samples.csv` の列

- `utc`（YYYYMMDDHH、UTC）
- ICAO
- 標高（ft）
- Q 群（hPa）
- 国内記事 A 群（`a100`、4 桁そのまま、該当なしは空欄）
- 気温（℃）
- 天気記号（対象降水のみ）
- `pa0`・`pa6`・`pa24`・`pa72`（各初期時刻の MSLP Pa、8 桁小数は再計算用）

### `summary.csv` の行区分

`summary.csv` の `group` は `all` が 2026 年、`extra-20250715` が 2025-07-15 を示す。kyushu-b6 などの b は対象日 00 UTC からの Run 遡り時間であり、FH は b + UTC 時となる。raw-b0 は同一空港・時刻における丸め前の Run 差（各 Run − 当日 00 UTC Run）、Qmid は Q + 0.5 hPa の感度比較、half_up-A などは A 群がある場合の直接比較、PA は ft 単位である。

```text
c5cde0c31e93dfed73d46cca9ad82622a89b08c68578dfb7592ea526122da717  samples.csv
3dcf5ffb4e227152dc63749763fef86c9f902c6e4a1ab90e81a7de3d7f24a73f  summary.csv
```
