type Point = [number, number];
type Lines = Record<string, Point[][]>;
export type Study = {
  study: string;
  trace: Lines;
  true: Lines;
  magnetic: Lines;
  stations: Record<string, Point>;
};

function point(value: unknown): value is Point {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite)
    && Math.abs(value[0]) <= 90 && Math.abs(value[1]) <= 180;
}

function lines(value: unknown): value is Lines {
  return !!value && typeof value === "object" && Object.keys(value).length > 0
    && Object.values(value).every(group => Array.isArray(group) && group.length > 0
      && group.every(line => Array.isArray(line) && line.length >= 2 && line.every(point)));
}

export async function loadTcaStudy(signal: AbortSignal): Promise<Study | null> {
  const response = await fetch("/tca-study.json", { signal, cache: "no-store" });
  if (!response.ok) return null;
  const value = await response.json();
  if (value?.study !== "20261224" || !lines(value.trace) || !lines(value.true)
    || !lines(value.magnetic) || !value.stations || !Object.values(value.stations).every(point)) return null;
  return value;
}
