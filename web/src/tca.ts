import geographiclib from "geographiclib-geodesic";

export const tcaPreferenceKey = "autonavlog.tca-visible.v1";
export const tcaColors = { standard: "#0F766E", imagery: "#22D3EE" };

type Point = [number, number];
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
    const point = earth.Direct(...center, start + (end - start) * i / steps, nm * 1852);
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
const bearing = (point: Point) => earth.Inverse(...kasumigaura, ...point).azi1!;
function rjakArc(from: Point, to: Point) {
  return [from, ...arc(kasumigaura, 5, bearing(from), bearing(to)).slice(1, -1), to];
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

export const tcaSectors = [
  aboveCtr("福岡", "RJFT", ne(325014, 1305119), 3001, 10000, daily, "RJFF AD2-24", "2026-10-01"),
  aboveCtr("中部", "RJGG", ne(345130, 1364819), 3001, 10000, later, "RJGG AD2-28", "2024-03-21"),
  aboveCtr("鹿児島", "RJFK", ne(314812, 1304310), 3001, 10000, daily, "RJFK AD2-11", "2021-09-09"),
  aboveCtr("鹿児島", "RJFM", ne(315238, 1312655), 3001, 10000, later, "RJFK AD2-11", "2021-09-09"),
  aboveCtr("浜松", "RJNH", ne(344501, 1374211), 4001, 6000, weekdays, "RJNH AD2-8", "2012-05-03"),
  hyakuriSector(1, 1300, 1800, [...rjakArc(p[1], p[2]), p[3], p[4]]),
  hyakuriSector(2, 1800, 2500, [p[4], p[3], p[5], p[6]]),
  hyakuriSector(4, 1500, 3999, [p[9], p[4], p[6], p[14], p[15]]),
  hyakuriSector(5, 1500, 4999, [p[15], p[14], p[16], p[17]]),
  hyakuriSector(25, 2000, 10000, [
    ...arc(hyakuri, 24, 3, 33), ...arc(hyakuri, 30, 33, 43), ...arc(hyakuri, 14.8, 43, 3),
  ]),
  aboveCtr("小松", "RJNK", ne(362338, 1362427), 6001, 7000, weekdays, "RJNK AD2-10", "2009-08-27"),
  aboveCtr("三沢", "RJSM", ne(404211, 1412206), 6001, 10000, weekdays, "RJSM AD2-9", "2009-08-27"),
  aboveCtr("三沢", "RJSH", ne(403307, 1412802), 6001, 10000, weekdays, "RJSM AD2-9", "2009-08-27"),
  aboveCtr("築城", "RJFZ", ne(334106, 1310225), 6001, 10000, weekdays, "RJFZ AD2-7", "2016-04-28"),
  aboveCtr("松島", "RJST", ne(382411, 1411243), 5001, 10000, weekdays, "RJST AD2-10", "2020-09-10"),
];
