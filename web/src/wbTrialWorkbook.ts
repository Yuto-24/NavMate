import { strToU8, zipSync } from "fflate";
import type { PlatformFile } from "./platform";
import type { WbInput } from "./weightBalanceInput";

const schemas = "http://schemas.openxmlformats.org";
const rel = schemas + "/officeDocument/2006/relationships";
const main = schemas + "/spreadsheetml/2006/main";
const drawing = schemas + "/drawingml/2006";
const names = ["INPUT", "W&B", "性能"];
const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

type Cell = string | number | null | { formula: string } | { serial: number; style: number };
const fx = (formula: string) => ({ formula });

function sheet(rows: Cell[][], headers: number[], chart = false) {
  const content = rows.map((cells, index) => {
    const n = index + 1;
    const values = cells.map((value, j) => {
      const ref = String.fromCharCode(66 + j) + n;
      const style = n === 2 ? 1 : headers.includes(n) ? 2 : typeof value === "number" ? 3 : 0;
      const tag = `<c r="${ref}" s="${style}"`;
      if (value === null) return "";
      if (typeof value === "object" && "serial" in value) {
        if (!Number.isFinite(value.serial)) throw new Error("WB_INVALID");
        return `<c r="${ref}" s="${value.style}"><v>${value.serial}</v></c>`;
      }
      if (typeof value === "number") {
        if (!Number.isFinite(value)) throw new Error("WB_INVALID");
        return `${tag}><v>${value}</v></c>`;
      }
      if (typeof value === "object") return `${tag}><f>${xml(value.formula)}</f></c>`;
      if (value.length > 32767 || /[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]/u.test(value)) throw new Error("WB_INVALID");
      return `${tag} t="inlineStr"><is><t xml:space="preserve">${xml(value.replace(/_x[0-9a-f]{4}_/gi, m => "_x005F_" + m.slice(1)))}</t></is></c>`;
    });
    return `<row r="${n}" ht="${n === 2 ? 26 : 18}" customHeight="1">${values.join("")}</row>`;
  });
  return `<worksheet xmlns="${main}" xmlns:r="${rel}">
    <sheetViews><sheetView showGridLines="0" workbookViewId="0"/></sheetViews>
    <cols><col min="1" max="1" width="2" customWidth="1"/><col min="2" max="2" width="29" customWidth="1"/>
    <col min="3" max="9" width="24" customWidth="1"/></cols>
    <sheetData>${content.join("")}</sheetData>
    ${chart ? '<drawing r:id="rId1"/>' : ""}</worksheet>`;
}

const styles = `<styleSheet xmlns="${main}">
  <numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>
    <numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm:ss"/></numFmts>
  <fonts count="4">${["222222", "AC201A", "FFFFFF", "164F9E"].map((color, i) =>
    `<font><sz val="${i === 1 ? 14 : 10}"/><color rgb="FF${color}"/><name val="Yu Gothic"/></font>`).join("")}</fonts>
  <fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
    ${["225C4D", "FFF1CA"].map(rgb => `<fill><patternFill patternType="solid"><fgColor rgb="FF${rgb}"/></patternFill></fill>`).join("")}</fills>
  <borders count="1"><border/></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="6">${[0, 0, 2, 3].map((fill, font) =>
    `<xf numFmtId="0" fontId="${font}" fillId="${fill}" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>`).join("")}
    ${[164, 165].map(id => `<xf numFmtId="${id}" fontId="3" fillId="3" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>`).join("")}
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

function relationships(...items: [string, string][]) {
  return `<Relationships xmlns="${schemas}/package/2006/relationships">${items.map(([kind, target], i) =>
    `<Relationship Id="rId${i + 1}" Type="${rel}/${kind}" Target="${target}"/>`).join("")}</Relationships>`;
}

function pack(input: string, balance: string, performance: string, chart: string) {
  const parts: Record<string, Uint8Array> = {};
  const overrides: string[] = [];
  function part(path: string, body: string, type?: string) {
    parts[path] = strToU8('<?xml version="1.0" encoding="UTF-8"?>' + body);
    if (type) overrides.push(`<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`);
  }
  part("_rels/.rels", relationships(["officeDocument", "xl/workbook.xml"]));
  part("xl/workbook.xml", `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets>${names.map((name, i) =>
    `<sheet name="${xml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets>
    <calcPr calcMode="auto" fullCalcOnLoad="1"/></workbook>`, "spreadsheetml.sheet.main");
  part("xl/_rels/workbook.xml.rels", relationships(["worksheet", "worksheets/sheet1.xml"],
    ["worksheet", "worksheets/sheet2.xml"], ["worksheet", "worksheets/sheet3.xml"], ["styles", "styles.xml"]));
  part("xl/styles.xml", styles, "spreadsheetml.styles");
  [input, balance, performance].forEach((body, i) => part(`xl/worksheets/sheet${i + 1}.xml`, body, "spreadsheetml.worksheet"));
  part("xl/worksheets/_rels/sheet2.xml.rels", relationships(["drawing", "../drawings/drawing1.xml"]));
  part("xl/drawings/drawing1.xml", `<xdr:wsDr xmlns:xdr="${drawing}/spreadsheetDrawing" xmlns:a="${drawing}/main">
    <xdr:twoCellAnchor>
      <xdr:from><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>24</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
      <xdr:to><xdr:col>8</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>44</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
      <xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="CG"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>
        <xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>
        <a:graphic><a:graphicData uri="${drawing}/chart"><c:chart xmlns:c="${drawing}/chart" xmlns:r="${rel}" r:id="rId1"/></a:graphicData></a:graphic>
      </xdr:graphicFrame><xdr:clientData/>
    </xdr:twoCellAnchor></xdr:wsDr>`, "drawing");
  part("xl/drawings/_rels/drawing1.xml.rels", relationships(["chart", "../charts/chart1.xml"]));
  part("xl/charts/chart1.xml", chart, "drawingml.chart");
  part("[Content_Types].xml", `<Types xmlns="${schemas}/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    ${overrides.join("")}</Types>`);
  return new Uint8Array(zipSync(parts));
}

function cgChart() {
  const points = ["架空制限枠", "離陸", "着陸（NAV表示値）"];
  const series = points.map((name, i) => {
    const ref = (axis: "x" | "y", cells: string) =>
      `<c:${axis}Val><c:numRef><c:f>'W&amp;B'!${cells}</c:f></c:numRef></c:${axis}Val>`;
    const row = 15 + i * 2;
    return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx><c:v>${name}</c:v></c:tx>
      <c:marker><c:symbol val="${["none", "diamond", "circle"][i]}"/><c:size val="${i === 2 ? 12 : 8}"/></c:marker>
      ${ref("x", i ? "$F$" + row : "$H$9:$H$13")}${ref("y", i ? "$C$" + row : "$I$9:$I$13")}<c:smooth val="0"/></c:ser>`;
  });
  const title = (text: string) => `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${xml(text)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`;
  const axis = (id: number, position: string, label: string) =>
    `<c:valAx><c:axId val="${id}"/><c:scaling><c:orientation val="minMax"/></c:scaling>
      <c:delete val="0"/><c:axPos val="${position}"/>${title(label)}<c:tickLblPos val="nextTo"/><c:crossAx val="${3 - id}"/><c:crosses val="min"/></c:valAx>`;
  return `<c:chartSpace xmlns:c="${drawing}/chart" xmlns:a="${drawing}/main"><c:chart>
    ${title("W&B重心図（架空制限枠・実運航禁止）")}<c:plotArea><c:layout/>
    <c:scatterChart><c:scatterStyle val="lineMarker"/>${series.join("")}<c:axId val="1"/><c:axId val="2"/></c:scatterChart>
    ${axis(1, "b", "重心CG (in)［架空］")}${axis(2, "l", "重量 (lb)")}</c:plotArea>
    <c:legend><c:legendPos val="r"/><c:overlay val="0"/></c:legend></c:chart></c:chartSpace>`;
}

function inputSheet({ aircraft, occupants, baggage, flight, fob, flightDate, etdJst, departure, arrival }: WbInput) {
  const weather = (label: string, end: WbInput["departure"]) => [label, end.icao, end.runway.value, end.oatC.value,
    end.windFromDeg.value, end.windKt.value, end.qnhInHg.value === null ? null : Math.round(end.qnhInHg.value * 100)];
  const serial = (date: string, offsetHours = 0) =>
    (Date.parse(date) - Date.UTC(1899, 11, 30)) / 86400000 + offsetHours / 24;
  const jst = (date: string) => ({ serial: serial(date, 9), style: 5 });
  return sheet([
    [], ["【実運航禁止】W&B試用 入力条件（架空基準）"], ["INPUT"], [],
    ["日付", "機体", "自重 (lb)", "Moment/1000", "燃料換算 (lb/gal)"],
    [{ serial: serial(flightDate), style: 4 }, aircraft.registration.value, aircraft.emptyWeightLb.value, aircraft.momentIndex.value, 6], [],
    ["座席", "氏名", "体重 (lb)"],
    ...occupants.map(({ name, weightLb }, i) => [["前席左", "前席右", "後席左", "後席右"][i]!, name.value, weightLb.value]), [],
    ["手荷物（固定）(lb)", "手荷物（1人分）(lb)"],
    [baggage.fixedLb.value, baggage.perPersonLb.value], [],
    ["区分", "ICAO", "RWY", "OAT (℃)", "風向 (°)", "風速 (kt)", "QNH×100 (inHg)"],
    weather("出発", departure), weather("到着", arrival), [],
    ["ETD JST", "ETE (min)", "ETA JST", "FOB (gal)", "地上燃料 (gal)", "BOF・NAV表示値 (gal)"],
    [jst(etdJst), flight.eteSeconds / 60, jst(flight.etaUtc), fob.gal, flight.ground.gal, flight.bof.gal],
  ], [5, 8, 14, 17, 21]);
}

function balanceSheet() {
  const load = (n: number, label: string, weight: string, arm: number | string) =>
    [label, fx(weight), typeof arm === "number" ? arm : fx(arm), fx(`C${n}*D${n}/1000`)];
  const frame = [["D6", "B6"], ["D6", "C6"], ["E6", "C6"], ["E6", "B6"], ["D6", "B6"]];
  const seats = ["前席左", "前席右", "後席左", "後席右"].map((name, i) =>
    load(i + 10, name, `INPUT!D${9 + i}`, i < 2 ? 130 : 165));
  const items = [["機体自重", fx("INPUT!D6"), null, fx("INPUT!E6")], ...seats]
    .map((row, i) => [...row, null, null, ...frame[i]!.map(fx)]);
  const required = [
    "COUNT(D10:D16)=7", "MIN(D10:D16)>0",
    "COUNT(INPUT!D6:F6)=3", "MIN(INPUT!D6:F6)>0", "COUNT(INPUT!B15:C15)=2", "MIN(INPUT!B15:C15)>=0",
    "COUNT(INPUT!E22:F22)=2", "MIN(INPUT!E22:F22)>=0", "COUNT(INPUT!D9:D12)>0",
    ...seats.map((_, i) => `OR(COUNTA(INPUT!C${9 + i}:D${9 + i})=0,AND(COUNT(INPUT!D${9 + i})=1,INPUT!D${9 + i}>0))`),
  ];
  function result(n: 17 | 19, name: string) {
    const landing = n === 19;
    const valid = landing ? "AND(COUNT(C17,INPUT!G22)=2,INPUT!G22>=0)" : `AND(${required.join(",")})`;
    const total = (col: string) => landing ? `${col}17+${col}18` : `SUM(${col}9:${col}16)`;
    const fuel = landing ? "SUM(C15:C16)+C18" : "SUM(C15:C16)";
    const verdict = `IF(OR(C${n}="",COUNT(B6:E6)<>4),"未入力あり",IF(${fuel}<0,"残燃料不足",` +
      `IF(OR(C${n}<B6,C${n}>C6,F${n}<D6,F${n}>E6),"架空重量・重心範囲外","架空範囲内・運航不可")))`;
    return [name, fx(`IF(${valid},${total("C")},"")`), null, fx(`IF(C${n}="","",${total("E")})`),
      fx(`IF(OR(C${n}="",C${n}<=0),"",E${n}*1000/C${n})`), fx(verdict)];
  }
  return sheet([
    [], ["【実運航禁止】W&B試用 重量重心比較（架空値）"], ["W&B"], [],
    ["架空最小重量 (lb)", "架空最大重量 (lb)", "架空前方CG限界 (in)", "架空後方CG限界 (in)"],
    [1800, 3200, 135, 155], [],
    ["項目", "重量 (lb)", "架空アーム (in)", "Moment/1000", "重心CG (in)", "判定", "枠CG (in)", "枠重量 (lb)"],
    ...items,
    load(14, "手荷物合計", "INPUT!B15+COUNT(INPUT!D9:D12)*INPUT!C15", 190),
    load(15, "搭載燃料 (FOB)", "INPUT!E22*INPUT!F6", 150),
    load(16, "地上消費（控除）", "-INPUT!F22*INPUT!F6", "D15"),
    result(17, "離陸"),
    load(18, "BOF控除（NAV表示値）", "-INPUT!G22*INPUT!F6", "D15"),
    result(19, "着陸（NAV表示値）"),
  ], [5, 8], true);
}

export function trialWorkbook(input: WbInput): PlatformFile {
  const end = (label: string, n: number) => [label, ..."CDEFGH".split("").map(col =>
    fx(`IF(ISBLANK(INPUT!${col}${n}),"",INPUT!${col}${n})`)), "未計算（試用対象外）"];
  const performance = sheet([
    [], ["【実運航禁止】W&B試用 離着陸性能（両端未計算）"], ["性能"], [],
    ["区分", "ICAO", "RWY", "OAT (℃)", "風向 (°)", "風速 (kt)", "QNH×100 (inHg)", "判定"],
    end("出発（離陸）", 18), end("到着（着陸）", 19),
  ], [5]);
  return {
    name: `NavMate_WB_TRIAL_NOT_FOR_FLIGHT_${input.flightDate.replaceAll("-", "")}.xlsx`,
    mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    content: pack(inputSheet(input), balanceSheet(), performance, cgChart()),
  };
}
