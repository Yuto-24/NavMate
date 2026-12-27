# #369 技術検証プローブの再現手順

本手順は [調査報告](./README.md) の調査根拠を第三者が再現するための最小検証手順である。公式配布物の改変や再配布は行わず、各実行環境のローカルに導入済みのファイルのみを参照する。

## 1. Windows x64 SimConnect DLL照合と停止時接続プローブ

`FlightSimulator.exe` と同じディレクトリの `SimConnect.dll` を対象に、本体停止中の Windows x64 上の新しい PowerShell で下記をそのまま実行し、`Open=0x80004005` と `HasHandle=False` を観測した。

**Windows x64 PowerShell** を開き、対象ディレクトリへ移動した状態で実行する。

```powershell
$ErrorActionPreference = 'Stop'
$dll = (Resolve-Path -LiteralPath '.\SimConnect.dll').Path
$sha = [Security.Cryptography.SHA256]::Create()
try { $digest = [BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($dll))) }
finally { $sha.Dispose() }
if ($digest.Replace("-", "") -ne "de5c30fc84ff3d3e2c06d629f23a1736aa20367c56f979eb9414ea708756fd56") { throw $dll }
Add-Type -Name Native -Namespace Test369 -MemberDefinition ('
[DllImport(@"'+$dll+'", ExactSpelling=true)]
public static extern int SimConnect_Open(out IntPtr h, string name, IntPtr wnd,
    uint msg, IntPtr evt, uint config);
[DllImport(@"'+$dll+'", ExactSpelling=true)]
public static extern int SimConnect_Close(IntPtr h);')
$h = [intptr]::Zero
$hr = [Test369.Native]::SimConnect_Open([ref]$h, "NavMate369", 0, 0, 0, [uint32]::MaxValue)
"Open=0x{0:X8} HasHandle={1}" -f $hr, ($h -ne [intptr]::Zero)
if ($hr -eq 0) { [Test369.Native]::SimConnect_Close($h) }
```

- **期待結果**
  - コード内で `SimConnect.dll` のSHA256が `de5c30fc84ff3d3e2c06d629f23a1736aa20367c56f979eb9414ea708756fd56`（1.39.12.0時点）と検証され、P/Invoke定義と `[uint32]::MaxValue` 等の型境界がロードされる。
  - MSFS本体が停止中の場合（負の対照）、`SimConnect_Open` は `0x80004005`（`E_FAIL`）を返し、ハンドル未取得として安全に終了する。
- **検証の限界**
  - 本体停止中の負の対照はDLL呼び出し規約とエラー応答の確認にとどまり、MSFS起動中のパイプ接続、`RECV_OPEN` 受信、機体イベントの実効性を保証しない。本体更新後はDLLハッシュが変わる可能性があるため、版と併せて再記録する。

## 2. WTG1000・気象UIパッケージのNode模擬プローブ

手元に導入済みの公式パッケージ（`workingtitle-instruments-g1000` 1.4.2 および `fs-base-ui` 0.1.10）を直接読み取り、Node.js標準の `vm` モック環境のみでイベント送出メソッドへの引数と一時気象プリセット呼び出しを確認する。公式JSファイルのコピーや再配布は行わない。

以下のスクリプトを `probe.cjs` として任意の作業ディレクトリに保存し、**Node 24.24.0** で `node probe.cjs "<Libraries>" "<html_ui>"` を実行する。引数 `<Libraries>` には `Official/Steam/workingtitle-instruments-g1000/html_ui/Pages/VCockpit/Instruments/NavSystems/WTG1000/Libraries` の実パスを、`<html_ui>` にはゲーム本体配下 `Packages/fs-base-ui/html_ui` の実パスを指定する。スクリプト内の想定ハッシュと一致しない場合は実行を停止する。

```javascript
const {readFileSync} = require('node:fs');
const {createHash} = require('node:crypto');
const {runInNewContext} = require('node:vm');
const assert = require('node:assert/strict');
const [libraries, ui] = process.argv.slice(2);
function read(file, digest) {
  const data = readFileSync(file);
  assert.equal(createHash('sha256').update(data).digest('hex'), digest);
  return data.toString('utf8');
}
const garmin = read(libraries + '/garminsdk.js',
  '2633a66e318e00f21947de00937a5d2336db8df2303bbdfc3179cd785124c44e');
const sdk = read(libraries + '/msfssdk.js',
  'a79d290b7cde7aab992bc3bd88ff533964de55000ac4fbf3a2290c432c95ce4d');
const weather = read(ui + '/JS/Services/Weather.js',
  '7c110720ed389033aeb8455b355635595366b281fbc8a1cda7cd1bf9512dd5a8');
const menu = read(ui + '/Templates/WeatherEditionMenu/WeatherEditionMenu.js',
  'b8b6ce01f78fdd2edad6748a8ac95c87cf32fe1f5fe06d5abf250ab1f13a54c5');

function loadClass(src, name, env) {
  const start = src.indexOf('class ' + name + ' ');
  const end = src.indexOf('\n    }', start);
  assert.ok(start >= 0 && end > start);
  return runInNewContext(src.slice(start, end + 6) + '; ' + name, env);
}
const names = new Proxy({}, {get: (_, prop) => prop});
const AP = loadClass(garmin, 'GarminAPStateManager', {
  msfsSdk: {APStateManager: class {}, APModeType: names, APLateralModes: names, APVerticalModes: names}
});
const keys = ['AP_HDG_HOLD_ON', 'FLIGHT_LEVEL_CHANGE_ON', 'AP_VS_ON', 'AP_ALT_HOLD_ON'];
const events = [];
for (const key of [...keys, 'THROTTLE1_SET']) {
  AP.prototype.handleKeyIntercepted.call({sendApModeEvent: (...a) => events.push([key,...a])}, {key});
}
assert.deepEqual(events, [
  [keys[0], 'LATERAL', 'HEADING', true], [keys[1], 'VERTICAL', 'FLC', true],
  [keys[2], 'VERTICAL', 'VS', true], [keys[3], 'VERTICAL', 'ALT', true]
]);
console.log(events);

const writes = [];
const inputs = {'AIRSPEED INDICATED:1': 126, 'INDICATED ALTITUDE': 3500, 'AIRSPEED MACH': 0.2};
const env = {
  exports: {DirectorState: {Active: 1}, SimVarValueType: names},
  SimVar: {GetSimVarValue: k => inputs[k], SetSimVarValue: (k,u,v) => writes.push([k,v])},
  Simplane: {getVerticalSpeed: () => -180},
  Coherent: {call: (...args) => writes.push(args)}
};
const FLC = loadClass(sdk, 'APFLCDirector', env);
FLC.prototype.activate.call({
  setSpeedCommand: {ias: 110}, setSpeedOnActivationFunc: FLC.defaultSetSpeedOnActivation,
  apValues: {isSelectedSpeedInMach: {get: () => false}, selectedAltitude: {get: () => 5500}},
  flcComputer: {activate() {}}
});
loadClass(sdk, 'APVSDirector', env).prototype.activate.call({});
assert.deepEqual(writes.filter(([k]) => k.includes('VAR_SET')),
  [['K:AP_SPD_VAR_SET',126], ['AP_VS_VAR_SET_ENGLISH',1,-180]]);
console.log(writes);

const calls = [];
class Listener {
  call(method, p) {
    const w = p.tWindLayers[0];
    calls.push([method, p.oSettings.dvMSLGLTemperature.value,
      w.dvAngleRad.value, w.dvSpeed.value, w.dvAltitude.value]);
    return calls.length === 1 ? Promise.resolve('accepted') : Promise.reject('rejected');
  }
}
const [listener, editor] = runInNewContext(weather + '\n' + menu +
  '\n[new WeatherListener(), WeatherEditionMenuElement.prototype]', {
    ViewListener: {ViewListener: Listener}, Coherent: {trigger(){}, on(){}},
    window: {g_globalVarMgr: {AskGlobalValue: () => '{}'}, customElements: {define(){}}},
    TemplateElement: class {}, checkAutoload(){}
  });
function test(angle, speed, temp) {
  const input = {oSettings: {dvMSLGLTemperature: {value: temp}}, tCloudLayers: [],
    tWindLayers: [{dvAngleRad: {value: angle}, dvSpeed: {value: speed}, dvAltitude: {value: 0}}]};
  const preset = editor.generateNewPresetData.call({m_w_local_preset: input});
  return new Promise(resolve => listener.updateTempWeatherPreset(preset,
    value => resolve(['ok',value]), error => resolve(['error',error])));
}
(async () => {
  assert.deepEqual(await test(Math.PI/2,10,15), ['ok','accepted']);
  assert.deepEqual(await test(1.5*Math.PI,20,5), ['error','rejected']);
  assert.deepEqual(calls, [['UpdateTempWeatherPreset',15,Math.PI/2,10,0],
    ['UpdateTempWeatherPreset',5,1.5*Math.PI,20,0]]);
  console.log(calls);
})();
```

- **期待結果**
  - 対象ファイルのハッシュ照合を通過後、WTG1000のキーハンドラ模擬で `HEADING`、`FLC`、`VS`、`ALT` 操作に対する送出メソッドへの引数が確認される。
  - `APFLCDirector.activate` 実行時に `K:AP_SPD_VAR_SET`（`126`）、`APVSDirector.activate` 実行時に `AP_VS_VAR_SET_ENGLISH`（slot 1、`-180`）が発行され、`THROTTLE1_SET` 単体では当該ハンドラからAPイベントが発行されないことを確認できる。
  - 気象メニュー模擬ではモックが呼び出し順序で1回目成功・2回目拒否を強制しており、`updateTempWeatherPreset` へ送信引数が届き成功・失敗の各コールバックが機能したことのみを示す（入力値の有効性や範囲外判定ではない）。
- **検証の限界**
  - Node `vm` 上の模擬Promiseによる確認でありCoherent GT実環境での非同期応答、MSFS内での空力追従、および一時気象プリセットの `AMBIENT` 反映遅延や単位解釈はいずれも未検証である。

## 3. NavMate垂直プロファイル投影の互換・境界プローブ

NavMateリポジトリのルートディレクトリにおいて、依存パッケージ導入済みの **Python 3.12.3** 環境を使用する。以下のスクリプトを `verify.py` として保存（または一時配置）し、`PYTHONPATH=src python verify.py` を実行する。入力には `docs/evidence/issue-173/acceptance/sources.zip` 内の合成FTDデータ3件を使用する。

```python
import json
from dataclasses import asdict
from zipfile import ZipFile
from autonavlog.application.vertical_profile import project_vertical_profile
from autonavlog.domain.calculation import CalculationOutcome
from autonavlog.domain.project import Project

with ZipFile("docs/evidence/issue-173/acceptance/sources.zip") as z:
    for name in ("general-ftd", "rjfm-return-500", "rjfm-return-1000"):
        last = json.loads(z.read(name + ".last-calculation.json"))
        old = json.loads(z.read(name + ".profile.json"))
        p = Project.model_validate_json(json.dumps(last["project"]))
        o = CalculationOutcome.model_validate_json(json.dumps(last["outcome"]))
        current = json.loads(json.dumps(asdict(project_vertical_profile(p, o))))
        assert len(current["segments"]) == (7 if name == "general-ftd" else 6)
        for marker in current["markers"]:
            marker.pop("ground_course_deg")
        assert current == old
        if name == "general-ftd":
            for seq in (2, 3):
                zone = o.sections[seq]
                assert zone.sequence == seq
                assert (zone.wind_direction_deg_from.adopted(), zone.wind_speed_kt.adopted()) == (190, 12)
        for s in o.sections:
            if s.wind_speed_kt.manual_override is not None:
                print(s.sequence, s.wind_direction_deg_from.automatic_value,
                      s.wind_speed_kt.automatic_value, s.wind_direction_deg_from.adopted(),
                      s.wind_speed_kt.adopted())
            if s.phase.value == "DESCENT":
                duration = s.zone_ete_seconds.adopted()
                dist = s.zone_distance_nm.adopted()
                gs = s.ground_speed_kt.adopted()
                if name.startswith("rjfm-return-"):
                    assert round(dist * 3600 / gs, 2) == 109.78
                    assert round(duration, 2) == (360 if name.endswith("-500") else 180)
                    assert s.performance_metadata["deceleration_duration_seconds"] == 0
                print(name, s.sequence, duration, dist, gs, dist * 3600 / gs, dist * 3600 / duration,
                      s.wind_direction_deg_from.adopted(), s.wind_speed_kt.adopted(),
                      s.temperature_c.adopted(), s.performance_metadata["deceleration_duration_seconds"])
                s.performance_metadata.pop("vertical_descent_duration_seconds")
        try:
            project_vertical_profile(p, o)
        except ValueError as error:
            assert "descent" in str(error)
            print(error)
        else:
            raise AssertionError(name)
```

- **期待結果**
  - `general-ftd` およびRJFM帰路（500 fpm / 1,000 fpm）の3件合計19区間すべてで現行 `project_vertical_profile` の出力が旧期待値と一致し、`markers` における `ground_course_deg` 追加のみを除外した比較で一致が確認される。
  - `general-ftd` の sequence 2 と 3 は風 270° 30kt から手動採用の 190° 12kt へ切り替わり、帰路 UMK から ARITA の距離÷GS は 109.78 秒、運用時間は 360 秒または 180 秒であり、直線で同時間となる速度はそれぞれ 41.87kt と 83.75kt であった。
  - 3件それぞれの保存プロファイルから `vertical_descent_duration_seconds` を削除した場合に `ValueError` が送出されること、ならびに採用気象（`adopted()`）の手入力優先とRJFM帰路の距離・時間非一意条件が確認される。
- **検証の限界**
  - 本確認は保存済み計画の再計算を伴わない垂直投影の一貫性を示すにとどまり、MSFS内のSR22Tが当該プロファイル通りに減速・降下できる空力成立を示すものではない。
