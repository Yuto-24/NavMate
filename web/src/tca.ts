import geographiclib from "geographiclib-geodesic";

export const tcaPreferenceKey = "autonavlog.tca-visible.v1";
export const tcaColors = { standard: "#0F766E", imagery: "#22D3EE" };

type Point = [number, number];
type Sector = {
  area: string; sector: string; hours: string; chart: string; effective: string;
  lower: number; upper: number; below?: [number, number]; positions: Point[];
};
const earth = geographiclib.Geodesic.WGS84;

function dms(value: number) {
  return Math.floor(value / 10000) + Math.floor(value / 100) % 100 / 60 + value % 100 / 3600;
}
function ne(lat: number, lon: number): Point {
  return [dms(lat), dms(lon)];
}
function arc(center: Point, nm: number, start: number, end: number): Point[] {
  const steps = Math.ceil(Math.abs(end - start));
  return Array.from({ length: steps + 1 }, (_, i) => {
    const point = earth.Direct(...center, start + (end - start) * i / (steps || 1), nm * 1852);
    return [point.lat2!, point.lon2!];
  });
}

const hyakuri = ne(361054, 1402453);
const kasumigaura = ne(360205, 1401134);
const p = {
  1: ne(360023, 1401723), 2: ne(355930, 1401651), 3: ne(355626, 1403002),
  4: ne(355732, 1402939), 5: ne(355600, 1403154), 6: ne(355600, 1403535),
  9: ne(360453, 1402703),
  14: ne(355600, 1403828), 15: ne(360407, 1403112),
  16: ne(355600, 1404746), 17: ne(360250, 1403803),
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
const cbe = ne(345128.82, 1364811.41);
const kcc = ne(351554.96, 1365453.73);
const gifu = ne(352340, 1365210);
const nagoya = ne(351518, 1365528);

const rjahLine10To13 = { 6: 282.8754492273879, 9: 281.8112727447098, 12: 281.279481763154 };
function hyakuriWest(inner: 6 | 9, outer: 9 | 12, side: "north" | "south") {
  const edge = (radius: 6 | 9 | 12) => side === "south"
    ? arc(hyakuri, radius, 253, rjahLine10To13[radius])
    : arc(hyakuri, radius, rjahLine10To13[radius], 323);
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

export const tcaSectors: Sector[] = [
  aboveCtr("福岡", "RJFT", ne(325014, 1305119), 3001, 10000, daily, "RJFF AD2-24", "2026-10-01"),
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
    ...publishedArc(cbe, 15, ne(343629, 1364739), ne(343718, 1365410)).slice(0, -1),
  ], [2501, 2999]),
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
  {
    area: "千歳", sector: "北②", lower: 8001, upper: 16000, hours: "月–金 08:00–20:00 JST",
    chart: "RJCC AD2-19", effective: "2023-06-15",
    positions: [ne(431414, 1413708), ne(431403, 1414327), ne(431055, 1413659)],
  },
  aboveCtr("浜松", "RJNH", ne(344501, 1374211), 4001, 6000, weekdays, "RJNH AD2-8", "2012-05-03"),
  hyakuriSector(1, 1300, 1800, [...publishedArc(kasumigaura, 5, p[1], p[2]), p[3], p[4]]),
  hyakuriSector(2, 1800, 2500, [p[4], p[3], p[5], p[6]]),
  hyakuriSector(4, 1500, 3999, [p[9], p[4], p[6], p[14], p[15]]),
  hyakuriSector(5, 1500, 4999, [p[15], p[14], p[16], p[17]]),
  hyakuriSector(11, 3000, 3999, hyakuriWest(9, 12, "south")),
  hyakuriSector(12, 2200, 3999, hyakuriWest(6, 9, "south")),
  hyakuriSector(15, 3000, 7000, hyakuriWest(9, 12, "north")),
  hyakuriSector(16, 2200, 7000, hyakuriWest(6, 9, "north")),
  hyakuriSector(25, 2000, 10000, [
    ...arc(hyakuri, 24, 3, 33), ...arc(hyakuri, 30, 33, 43), ...arc(hyakuri, 14.8, 43, 3),
  ]),
  aboveCtr("小松", "RJNK", ne(362338, 1362427), 6001, 7000, weekdays, "RJNK AD2-10", "2009-08-27"),
  aboveCtr("三沢", "RJSM", ne(404211, 1412206), 6001, 10000, weekdays, "RJSM AD2-9", "2009-08-27"),
  aboveCtr("三沢", "RJSH", ne(403307, 1412802), 6001, 10000, weekdays, "RJSM AD2-9", "2009-08-27"),
  aboveCtr("築城", "RJFZ", ne(334106, 1310225), 6001, 10000, weekdays, "RJFZ AD2-7", "2016-04-28"),
  aboveCtr("松島", "RJST", ne(382411, 1411243), 5001, 10000, weekdays, "RJST AD2-10", "2020-09-10"),
];
