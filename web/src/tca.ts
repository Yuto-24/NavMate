import geographiclib from "geographiclib-geodesic";
import overview from "./tcaOverview.json" with { type: "json" };

export const tcaPreferenceKey = "autonavlog.tca-visible.v1";
export const tcaColors = { standard: "#0F766E", imagery: "#22D3EE" };

type Point = [number, number];
export const tcaOverview = overview as { outer: Point[][]; inner: Point[][] };
type Sector = {
  area: string; sector: string; hours: string; chart: string; effective: string;
  pca?: { chart: string; effective: string };
  lower: number; upper: number; below?: [number, number]; positions: Point[];
};
const earth = geographiclib.Geodesic.WGS84;

function dms(value: number) {
  return Math.floor(value / 10000) + Math.floor(value / 100) % 100 / 60 + value % 100 / 3600;
}
function ne(lat: number, lon: number): Point {
  return [dms(lat), dms(lon)];
}
function radial(center: Point, nm: number, bearing: number): Point {
  const point = earth.Direct(...center, bearing, nm * 1852);
  return [point.lat2!, point.lon2!];
}
function arc(center: Point, nm: number, start: number, end: number): Point[] {
  const steps = Math.ceil(Math.abs(end - start));
  return Array.from({ length: steps + 1 }, (_, i) =>
    radial(center, nm, i === steps ? end : start + (end - start) * i / steps));
}

const hyakuri = ne(361054, 1402453);
const kasumigaura = ne(360205, 1401134);
const p = {
  1: ne(360023, 1401723), 2: ne(355930, 1401651), 3: ne(355626, 1403002),
  4: ne(355732, 1402939), 5: ne(355600, 1403154), 6: ne(355600, 1403535),
  9: ne(360453, 1402703), 10: ne(361321, 1400930), 11: ne(360602, 1402056),
  14: ne(355600, 1403828), 15: ne(360407, 1403112),
  16: ne(355600, 1404746), 17: ne(360250, 1403803),
  19: ne(360503, 1410017), 21: ne(360500, 1403600), 24: ne(361619, 1402619),
  25: ne(361628, 1402245), 26: ne(361630, 1403849), 30: ne(361913, 1404125),
};
function publishedArc(center: Point, nm: number, from: Point, to: Point): Point[] {
  const start = earth.Inverse(...center, ...from).azi1!;
  const target = earth.Inverse(...center, ...to).azi1!;
  const end = start + ((target - start + 540) % 360 - 180);
  const first = Math.floor(Math.min(start, end)) + 1;
  const last = Math.ceil(Math.max(start, end)) - 1;
  const interior = first > last ? [] : arc(center, nm, first, last);
  return [from, ...(start < end ? interior : interior.reverse()), to];
}

const kagoshima = ne(314812, 1304310);
const miyazaki = ne(315238, 1312655);
const kansai = ne(342603, 1351358);
const haneda = ne(353312, 1394652);
const narita = ne(354555, 1402308);
const nhc = ne(261230.71, 1273834.32);
const kadena = ne(262120.20, 1274603.48);
const chitose = ne(424740, 1413959);
const zyt = ne(424552, 1414025);
const cbe = ne(345128.82, 1364811.41);
const kcc = ne(351554.96, 1365453.73);
const gifu = ne(352340, 1365210);
const nagoya = ne(351518, 1365528);

function chubuNorthEdge(nm: 15 | 18, endpoint: Point): Point[] {
  const bearing = earth.Inverse(...cbe, ...endpoint).azi1!;
  return [endpoint, ...arc(cbe, nm, bearing, 349 - 360).slice(1)];
}

const cbe14West = arc(cbe, 14, 334.7771098846117, 349);
const cbe14East = arc(cbe, 14, 349, 357.65843037195447);
const cbe14South = arc(cbe, 14, 160.2198133141807, 182.24869841304306);
const cbe15South = publishedArc(cbe, 15, ne(343629, 1364739), ne(343718, 1365410));

const chitoseNorthWest: Point = [43.054689667935726, 141.5833806179906];
const chitoseNorthEast: Point = [43.05169149845087, 141.68747923493652];
const chitosePcaWest = ne(425635, 1413558);
const chitosePcaEast = ne(425708, 1414218);

const chitoseWestArc = arc(chitose, 5, 28.206791890526087, 330.39036996479666 - 360);
const hwe45 = [
  ne(422858, 1410950), ...arc(ne(414626.51, 1404955.98), 45, 19, 17),
  radial(chitose, 30, 232.89484274674982),
];
const naha25 = arc(nhc, 25, 45, 170);
const naha30 = arc(nhc, 30, 45, 170);

const rjahLine10To22 = {
  at293: radial(hyakuri, 13.097710464228369, 293),
  at323: radial(hyakuri, 17.80821118255561, 323),
  at19nm: 326.53239031378854,
};
const rjahLine25To29 = { 6: 343.5556516936496, 9: 351.88181625357646, 19: 360 + 0.2905610666736 };
const rjahCtr = {
  line27To24: 13.483061462642187, line27To26: 61.00384212330208,
  line23To21: 130.30201153918387, line12To11: 217.88929924013115,
};
const rjahOuter = {
  line26To30: 59.44298285390278, line21To19: 113.29583272072809, line17To16: 127.34948047277058,
};
const rjahLine10To13 = { 5: 283.5144604043427, 6: 282.8754492273879, 9: 281.8112727447098, 12: 281.279481763154 };
const rjahNorthWest = arc(hyakuri, 12, rjahLine10To13[12], 293);
const rjahNorth = arc(hyakuri, 12, 293, 323);
const rjahInner = arc(hyakuri, 6, 323, rjahLine25To29[6]);
const rjahEast = arc(hyakuri, 14.8, rjahOuter.line26To30, rjahOuter.line21To19);
const rjahNorthEast = arc(hyakuri, 6, rjahLine25To29[6], 360 + 33);

function hyakuriWest(inner: 6 | 9, outer: 9 | 12, side: "north" | "south") {
  const edge = (radius: 6 | 9 | 12) => {
    if (side === "south") return arc(hyakuri, radius, 253, rjahLine10To13[radius]);
    if (radius === 12) return [...rjahNorthWest, ...rjahNorth.slice(1)];
    return arc(hyakuri, radius, rjahLine10To13[radius], 323);
  };
  return [...edge(outer), ...edge(inner).reverse()];
}

const weekdays = "平日 08:00–20:00 JST（祝日除く）";
const daily = "毎日 08:00–19:30 JST";
const later = "毎日 08:30–20:00 JST";

function aboveCtr(area: string, airport: string, center: Point, lower: number, upper: number,
  hours: string, chart: string, effective: string) {
  return { area, sector: airport + " CTR上空", lower, upper, hours, chart, effective,
    positions: arc(center, 5, 0, 360).slice(0, -1) };
}

function hyakuriSector(number: number, lower: number, upper: number, positions: Point[]) {
  return { area: "百里", sector: String(number), lower, upper, hours: weekdays,
    chart: "RJAH AD2-10", effective: "2019-08-15", positions };
}

function chubuSector(sector: string, lower: number, positions: Point[], below?: [number, number]): Sector {
  return { area: "中部", sector, lower, upper: 10000, below, hours: later,
    chart: "RJGG AD2-28", effective: "2024-03-21", positions };
}

function kansaiSector(sector: string, lower: number, positions: Point[]): Sector {
  return { area: "関西", sector, lower, upper: 10000, hours: daily,
    chart: "RJBB AD2-19", effective: "2025-04-17", positions };
}

function chitoseSector(sector: string, lower: number, upper: number, positions: Point[], below?: [number, number]): Sector {
  return { area: "千歳", sector, lower, upper, below, hours: "月–金 08:00–20:00 JST",
    chart: "RJCC AD2-19", effective: "2023-06-15", positions };
}

const nr1 = {
  1: ne(354002, 1394846), 2: ne(353811, 1394711), 3: ne(353213, 1395253), 4: ne(353215, 1395606),
  5: ne(353509, 1395605), 6: ne(353758, 1395235), 7: ne(353049, 1395216), 8: ne(352812, 1394709),
  9: ne(352557, 1394845), 10: ne(352825, 1395358), 11: ne(354209, 1395037), 12: ne(353215, 1395822),
  13: ne(353701, 1395821), 14: ne(353949, 1395450), 15: ne(352347, 1395018), 16: ne(352615, 1395531),
  17: ne(354337, 1395153), 18: ne(353216, 1395955), 21: ne(352228, 1395114), 22: ne(352456, 1395627),
  23: ne(354546, 1395344), 24: ne(353217, 1400212), 27: ne(351957, 1395300), 28: ne(352225, 1395814),
  29: ne(354610, 1395404), 30: ne(353217, 1400444), 35: ne(351820, 1395409), 36: ne(352048, 1395923),
  37: ne(354640, 1400057), 38: ne(353218, 1400711), 39: ne(353818, 1400708), 40: ne(354312, 1400547),
  41: ne(354600, 1400216), 42: ne(351636, 1395522), 43: ne(351904, 1400036), 44: ne(354857, 1395629),
};

function tokyoSector(sector: string, lower: number, airport: "RJTT" | "RJAA", positions: Point[]): Sector {
  const pca = airport === "RJAA"
    ? { chart: "RJAA AD2-31", effective: "2026-11-26" }
    : { chart: "RJTT AD2-26", effective: "2026-04-16" };
  return { area: "東京", sector, lower, upper: 10000, hours: airport === "RJAA" ? daily : tokyoWest, pca,
    chart: "RJTT AD2-28", effective: "2025-10-02", positions };
}

function nahaSector(sector: string, lower: number, upper: number, positions: Point[]): Sector {
  return { area: "那覇", sector, lower, upper, hours: "毎日 07:30–20:30 JST",
    chart: "ROAH AD2-24", effective: "2026-02-19", positions };
}

const tokyoWest = "毎日 08:00–21:00 JST";

export const tcaSectors: Sector[] = [
  aboveCtr("福岡", "RJFT", ne(325014, 1305119), 3001, 10000, daily, "RJFF AD2-24", "2026-10-01"),
  {
    area: "福岡", sector: "PCA直上", lower: 5001, upper: 10000, hours: daily,
    chart: "RJFF AD2-24", effective: "2026-10-01", positions: [
      ne(334417, 1301752), ne(334620, 1302211), ne(334202, 1302507), ne(334104, 1302546),
      ...publishedArc(ne(333504, 1302706), 5, ne(334003, 1302628), ne(333757, 1302213)),
      ne(333902, 1302129), ne(333959, 1302049),
    ],
  },
  kansaiSector("PCA1・2直上", 5001, [
    ne(343824, 1351215), ne(343815, 1351930), ne(343809, 1352433), ne(343520, 1352558),
    ne(343408, 1352524), ne(343415, 1352014), ne(343313, 1351945),
    ...publishedArc(kansai, 5, ne(343044, 1351603), ne(343047, 1351201)), ne(343306, 1351206),
  ]),
  kansaiSector("PCA3直上", 4001, [
    ne(343408, 1352524), ne(343147, 1352417), ne(343313, 1351945), ne(343415, 1352014),
  ]),
  kansaiSector("PCA5直上", 4001, [
    ne(341943, 1350938), ne(342347, 1350538),
    ...publishedArc(kansai, 5, ne(342520, 1350758), ne(342119, 1351202)),
  ]),
  kansaiSector("PCA6直上", 5001, [
    ne(341943, 1350938), ne(341827, 1350745), ne(342231, 1350345), ne(342347, 1350538),
  ]),
  kansaiSector("PCA7・8直上", 7001, [
    ne(341827, 1350745), ne(341653, 1350524), ne(341449, 1350219),
    ne(341853, 1345820), ne(342057, 1350125), ne(342231, 1350345),
  ]),
  kansaiSector("大阪PCA2直上", 4001, [
    ne(344335, 1353409), ne(344038, 1353034), ne(343953, 1353128), ne(344250, 1353504),
  ]),
  kansaiSector("大阪PCA3・4直上", 5001, [
    ne(344250, 1353504), ne(343953, 1353128), ne(343930, 1353157), ne(343714, 1353028),
    ...publishedArc(ne(344112, 1353304), 9, ne(343317, 1352752), ne(343639, 1354230)),
    ne(344005, 1353822),
  ]),
  aboveCtr("中部", "RJGG", ne(345130, 1364819), 3001, 10000, later, "RJGG AD2-28", "2024-03-21"),
  chubuSector("CBE 325°T–339°T", 4000, [
    ...arc(cbe, 25, 325, 339), ...arc(cbe, 20, 339, 325),
  ]),
  chubuSector("KCC 063°T–126°T", 3500, [
    ...arc(kcc, 15, 63, 126), ...arc(kcc, 8, 126, 63),
  ]),
  chubuSector("KCC 344°T–126°T", 4000, [
    ...arc(kcc, 18, -16, 63), ...arc(kcc, 20, 63, 126),
    ...arc(kcc, 15, 126, 63), ...arc(kcc, 14, 63, -16),
  ]),
  chubuSector("KCC 344°T–106°T", 6000, [
    ...arc(kcc, 25, -16, 106), ...arc(kcc, 20, 106, 63), ...arc(kcc, 18, 63, -16),
  ]),
  chubuSector("岐阜CTR直上", 6001, [
    ...arc(gifu, 5, 190.67836754322 - 360, 133.4631529065044),
    ...arc(nagoya, 5, 10.710169103228, 313.494954466249 - 360).slice(1, -1),
  ]),
  chubuSector("名古屋PCA P1直上", 4001, [
    ne(351103, 1370057), ne(350913, 1365637), ne(350633, 1365818), ne(350824, 1370238),
  ]),
  chubuSector("名古屋PCA P9直上", 5001, [
    ne(350824, 1370238), ne(350633, 1365818),
    ...publishedArc(kcc, 13, ne(350338, 1370008), ne(350531, 1370426)),
  ]),
  chubuSector("PCA北P2直上", 5501, [
    ne(350238, 1364810), ne(345942, 1364852), ne(345845, 1364256), ne(350138, 1364152),
  ]),
  chubuSector("PCA北P5直上", 7001, [
    ne(350436, 1364742), ne(350238, 1364810), ne(350138, 1364152), ne(350333, 1364109),
  ]),
  chubuSector("PCA南P2直上", 5501, [
    ne(344406, 1365234), ne(344109, 1365315), ne(344011, 1364710), ne(344310, 1364648),
  ]),
  chubuSector("PCA南P3上下", 7001, [
    ne(344109, 1365315), ne(343911, 1365343), ne(343811, 1364726), ne(344011, 1364710),
  ], [1500, 1799]),
  chubuSector("PCA南P6上下", 7001, [
    ne(343718, 1365410), ...publishedArc(cbe, 18, ne(343420, 1365452), ne(343329, 1364801)),
    ...cbe15South.slice(0, -1),
  ], [2501, 2999]),
  chubuSector("PCA最北西P5直上", 7001, [
    ...chubuNorthEdge(18, ne(350801, 1363929)),
    ...chubuNorthEdge(15, ne(350507, 1364034)).reverse(),
  ]),
  chubuSector("PCA最北東P8上下", 7001, [
    ...chubuNorthEdge(18, ne(350926, 1364634)).reverse(),
    ...chubuNorthEdge(15, ne(350628, 1364716)),
  ], [2500, 2999]),
  chubuSector("PCA北P5西14–15NM直上", 7001, [
    ...chubuNorthEdge(15, ne(350507, 1364034)), ...cbe14West.slice().reverse(),
  ]),
  chubuSector("PCA北P5東14–15NM直上", 7001, [
    ...chubuNorthEdge(15, ne(350628, 1364716)), ...cbe14East,
  ]),
  chubuSector("PCA北P7上下", 7001, [
    ne(350333, 1364109), ...cbe14West, ...cbe14East.slice(1), ne(350436, 1364742),
  ], [1800, 2499]),
  chubuSector("PCA南P4上下", 7001, [
    ne(343911, 1365343), ...cbe14South, ne(343811, 1364726),
  ], [1500, 2499]),
  chubuSector("PCA南P5直上", 7001, [...cbe14South, ...cbe15South]),
  chubuSector("CBE・KCC北西", 3500, [
    ...arc(cbe, 20, 318, 339), radial(cbe, 25, 339),
    ...arc(kcc, 18, 288.66108817274414, 344), ...arc(kcc, 14, 344, 303.21340089633935),
    ...chubuNorthEdge(18, ne(350801, 1363929)).reverse(), ne(350507, 1364034),
    ...arc(cbe, 14, 334.7771098846117, 318),
  ]),
  tokyoSector("羽田CTR・第一PCA中央", 4001, "RJTT", [
    nr1[2], nr1[1], nr1[6], nr1[5], nr1[4], ...publishedArc(haneda, 5, nr1[3], nr1[7]),
    nr1[10], nr1[9], nr1[8], ...arc(haneda, 5, 178, 362),
  ]),
  tokyoSector("第一PCA東・内側", 5001, "RJTT", [
    nr1[1], nr1[11], nr1[14], nr1[13], nr1[12], nr1[4], nr1[5], nr1[6],
  ]),
  tokyoSector("第一PCA東・外側", 6001, "RJTT", [
    nr1[11], nr1[17], nr1[23], nr1[29], nr1[44], nr1[37], nr1[41], nr1[40],
    nr1[39], nr1[38], nr1[30], nr1[24], nr1[18], nr1[12], nr1[13], nr1[14],
  ]),
  tokyoSector("第一PCA南・内側", 5001, "RJTT", [nr1[9], nr1[10], nr1[16], nr1[15]]),
  tokyoSector("第一PCA南・外側", 6001, "RJTT", [
    nr1[15], nr1[16], nr1[22], nr1[28], nr1[36], nr1[43], nr1[42], nr1[35], nr1[27], nr1[21],
  ]),
  tokyoSector("成田PCA南・内側", 4001, "RJAA", [
    ...publishedArc(narita, 5, ne(354055, 1402315), ne(354352, 1402845)),
    ne(354008, 1403128), ne(353724, 1402545),
  ]),
  tokyoSector("成田PCA南・中間", 5001, "RJAA", [
    ne(353724, 1402545), ne(354008, 1403128), ne(353751, 1403308), ne(353507, 1402723),
  ]),
  tokyoSector("成田PCA南・外側", 6001, "RJAA", [
    ne(353507, 1402723), ne(353751, 1403308), ne(353539, 1403443),
    ne(353134, 1403739), ne(352849, 1403155), ne(353255, 1402858),
  ]),
  aboveCtr("鹿児島", "RJFK", kagoshima, 3001, 10000, daily, "RJFK AD2-11", "2021-09-09"),
  aboveCtr("鹿児島", "RJFM", miyazaki, 3001, 10000, later, "RJFK AD2-11", "2021-09-09"),
  {
    area: "鹿児島", sector: "鹿児島PCA直上", lower: 5001, upper: 10000, hours: daily,
    chart: "RJFK AD2-11", effective: "2021-09-09",
    positions: [
      ...publishedArc(kagoshima, 5, ne(314313, 1304349), ne(314513, 1304753)),
      ne(314322, 1304908), ne(314138, 1305018), ne(313902, 1305204),
      ne(313702, 1304800), ne(313938, 1304615), ne(314122, 1304504),
    ],
  },
  {
    area: "鹿児島", sector: "宮崎PCA直上", lower: 2701, upper: 10000, hours: later,
    chart: "RJFK AD2-11", effective: "2021-09-09",
    positions: [
      ...publishedArc(miyazaki, 5, ne(315004, 1313158), ne(315604, 1313112)),
      ne(315706, 1314352), ne(315106, 1314430),
    ],
  },
  nahaSector("北西", 2000, 10000, [
    ne(263746.4, 1270652.4), ne(262510.8, 1270653.4),
    ...arc(ne(262316, 1270613), 2, 18, 51),
    ...arc(nhc, 30, 293.6258062422333, 353.6969647025021),
    ...arc(nhc, 38, 350.2969474734745, 312),
  ]),
  nahaSector("外側", 4000, 10000, [
    ne(264848.9, 1275715.1),
    ...publishedArc(nhc, 55, ne(265952.8, 1281002.7), ne(264431.1, 1282830.8)),
    ne(262936.9, 1281623.3), ...arc(nhc, 38, 64, 269.7468326612022),
    ...arc(nhc, 30, 269.5960693325891, 170), ...naha30.slice(0, -1).reverse(),
    ...arc(nhc, 30, 45, 19.874879185542824).slice(1),
    ...arc(ne(264413.9, 1274553.2), 5, 133.16572122904122, 65.58377048775459).slice(1),
  ]),
  nahaSector("NHC 25–30NM南東", 3000, 3999, [...naha30, ...naha25.slice().reverse()]),
  nahaSector("嘉手納内側", 2000, 3999, [
    ...naha25, ...arc(nhc, 10, 170, 67), ne(261633.7, 1274845), ne(261716.9, 1274920.1),
    ...arc(kadena, 5, 143, 62.142531294114065),
  ]),
  chitoseSector("北②", 8001, 16000, [ne(431414, 1413708), ne(431403, 1414327), ne(431055, 1413659)]),
  chitoseSector("PCA南端直上", 8001, 20000, [
    ne(423442, 1413906), ne(423519, 1414609),
    ...publishedArc(zyt, 18, ne(422836, 1414719), ne(422752, 1414005)),
  ]),
  chitoseSector("PCA北西②直上", 8001, 16000, [
    ...publishedArc(zyt, 18, ne(430325, 1413459), ne(430351, 1414107)),
    chitoseNorthEast, chitoseNorthWest,
  ]),
  chitoseSector("PCA北西中段直上", 8001, 20000, [
    chitoseNorthWest, chitoseNorthEast, chitosePcaEast, chitosePcaWest,
  ]),
  chitoseSector("PCA北西①上下", 6001, 20000, [
    chitosePcaWest, chitosePcaEast, ...chitoseWestArc,
  ], [2001, 2999]),
  chitoseSector("CTR西側", 6001, 20000, [
    ...arc(chitose, 5, 136.8817847935703 - 360, 330.39036996479666 - 360),
    ...chitoseWestArc.slice(0, -1).reverse(),
  ]),
  chitoseSector("西部", 8000, 20000, [
    ne(424739, 1411616), ...hwe45, ...arc(chitose, 30, 232.89484274674982, 272.4974391779239).slice(1),
  ]),
  chitoseSector("南西④", 13001, 20000, [
    ...arc(chitose, 30, 228.86895920652523, 232.89484274674982).slice(0, -1), ...hwe45.slice().reverse(),
  ]),
  aboveCtr("浜松", "RJNH", ne(344501, 1374211), 4001, 6000, weekdays, "RJNH AD2-8", "2012-05-03"),
  hyakuriSector(1, 1300, 1800, [...publishedArc(kasumigaura, 5, p[1], p[2]), p[3], p[4]]),
  hyakuriSector(2, 1800, 2500, [p[4], p[3], p[5], p[6]]),
  hyakuriSector(4, 1500, 3999, [p[9], p[4], p[6], p[14], p[15]]),
  hyakuriSector(5, 1500, 4999, [
    p[15], p[14], p[16], radial(hyakuri, 14.8, rjahOuter.line17To16), p[17],
  ]),
  hyakuriSector(8, 1300, 5999, [
    p[11], p[9], p[15], p[17],
    ...arc(hyakuri, 14.8, rjahOuter.line17To16, rjahOuter.line21To19), p[21],
    ...arc(hyakuri, 5, rjahCtr.line23To21, rjahCtr.line12To11),
  ]),
  hyakuriSector(9, 1500, 8000, [p[30], p[19], ...rjahEast.slice().reverse()]),
  hyakuriSector(11, 3000, 3999, hyakuriWest(9, 12, "south")),
  hyakuriSector(12, 2200, 3999, hyakuriWest(6, 9, "south")),
  hyakuriSector(13, 1300, 8000, [
    p[26], ...rjahEast, p[21], ...arc(hyakuri, 5, rjahCtr.line23To21, rjahCtr.line27To26),
  ]),
  hyakuriSector(14, 4000, 7000, [p[10], rjahLine10To22.at293, ...rjahNorthWest.slice().reverse()]),
  hyakuriSector(15, 3000, 7000, hyakuriWest(9, 12, "north")),
  hyakuriSector(16, 2200, 7000, hyakuriWest(6, 9, "north")),
  hyakuriSector(17, 1300, 7000, [
    ...arc(hyakuri, 6, rjahLine10To13[6], 323), ...rjahInner.slice(1), p[25], p[24],
    ...arc(hyakuri, 5, rjahCtr.line27To24, rjahLine10To13[5] - 360),
  ]),
  hyakuriSector(18, 1300, 10000, [
    p[25], p[24], ...arc(hyakuri, 5, rjahCtr.line27To24, rjahCtr.line27To26),
    p[26], ...arc(hyakuri, 14.8, rjahOuter.line26To30, 43),
    ...arc(hyakuri, 14.8, 43, 33).slice(1), ...rjahNorthEast.slice().reverse(),
  ]),
  hyakuriSector(20, 3500, 7000, [
    rjahLine10To22.at293, rjahLine10To22.at323, ...rjahNorth.slice().reverse(),
  ]),
  hyakuriSector(21, 2500, 7000, [
    rjahLine10To22.at323, ...arc(hyakuri, 19, rjahLine10To22.at19nm, rjahLine25To29[19]),
    ...arc(hyakuri, 9, rjahLine25To29[9], 323), radial(hyakuri, 12, 323),
  ]),
  hyakuriSector(22, 1500, 7000, [...rjahInner, ...arc(hyakuri, 9, rjahLine25To29[9], 323)]),
  hyakuriSector(23, 2500, 10000, [
    ...arc(hyakuri, 19, rjahLine25To29[19], 360 + 3), radial(hyakuri, 14.8, 3),
    ...arc(hyakuri, 9, 360 + 3, rjahLine25To29[9]),
  ]),
  hyakuriSector(24, 1500, 10000, [
    ...rjahNorthEast, ...arc(hyakuri, 14.8, 33, 3), ...arc(hyakuri, 9, 360 + 3, rjahLine25To29[9]),
  ]),
  hyakuriSector(25, 2000, 10000, [
    ...arc(hyakuri, 24, 3, 33), ...arc(hyakuri, 30, 33, 43), ...arc(hyakuri, 14.8, 43, 3),
  ]),
  aboveCtr("小松", "RJNK", ne(362338, 1362427), 6001, 7000, weekdays, "RJNK AD2-10", "2009-08-27"),
  aboveCtr("三沢", "RJSM", ne(404211, 1412206), 6001, 10000, weekdays, "RJSM AD2-9", "2009-08-27"),
  aboveCtr("三沢", "RJSH", ne(403307, 1412802), 6001, 10000, weekdays, "RJSM AD2-9", "2009-08-27"),
  aboveCtr("築城", "RJFZ", ne(334106, 1310225), 6001, 10000, weekdays, "RJFZ AD2-7", "2016-04-28"),
  {
    area: "松島", sector: "霞目CTR直上", lower: 5001, upper: 6000, hours: weekdays,
    chart: "RJST AD2-10", effective: "2020-09-10",
    positions: arc(ne(381408, 1405523), 5, 252.2897861504922, 472.0435471828473),
  },
  aboveCtr("松島", "RJST", ne(382411, 1411243), 5001, 10000, weekdays, "RJST AD2-10", "2020-09-10"),
];
