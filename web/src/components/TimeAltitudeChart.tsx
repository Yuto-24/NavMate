import type { ProfilePoint, VerticalProfile } from "../types";
import { Button, Section } from "./ui";
import "./TimeAltitudeChart.css";

const namedKinds = new Set([
  "AIRPORT", "DEPARTURE_REFERENCE", "ROUTE_POINT", "VISUAL_REPORTING_POINT", "DESTINATION", "CHECK_POINT",
]);
const left = 101;
const right = 876;

function tickStep(range: number, count: number) {
  const unit = 10 ** Math.floor(Math.log10(range / count));
  return [1, 2, 5, 10].map(n => n * unit).find(step => step * count >= range) ?? 10 * unit;
}

function chartLabels(profile: VerticalProfile, x: (seconds: number) => number) {
  const rowEnds: number[] = [];
  const labels = profile.markers.filter(m => namedKinds.has(m.kind))
    .sort((a, b) => a.point.elapsed_seconds - b.point.elapsed_seconds)
    .map(({ point, kind, name }) => {
      const cx = x(point.elapsed_seconds);
      const width = Math.min(right - left, Array.from(name).reduce((w, ch) => w + (ch <= "~" ? 11 : 16), 0));
      const start = Math.max(left, Math.min(right - width, cx - width / 2));
      const free = rowEnds.findIndex(end => end + 10 <= start);
      const row = free < 0 ? rowEnds.length : free;
      rowEnds[row] = start + width;
      return { point, kind, name, cx, labelX: start + width / 2, row, width };
    });
  return { labels, rows: rowEnds.length };
}

export function TimeAltitudeChart({ profile, stale, version }: {
  profile: VerticalProfile; stale: boolean; version: string;
}) {
  const points = profile.segments.flatMap(segment => segment.points);
  const duration = points.at(-1)?.elapsed_seconds;
  if (!duration) return null;
  const x = (seconds: number) => left + seconds / duration * (right - left);
  const { labels, rows } = chartLabels(profile, x);
  const from = labels.find(m => m.kind === "AIRPORT")?.name;
  const to = labels.find(m => m.kind === "DESTINATION")?.name;
  const top = 24 + rows * 22;
  const bottom = top + 390;
  const low = points.reduce((min, p) => Math.min(min, p.altitude_ft_msl), 0);
  const high = points.reduce((max, p) => Math.max(max, p.altitude_ft_msl), 1);
  const step = tickStep(high - low, 9);
  const floor = Math.floor(low / step) * step;
  const ceiling = Math.ceil(high / step) * step;
  const y = (height: number) => bottom - (height - floor) / (ceiling - floor) * (bottom - top);
  const coords = (point: ProfilePoint) => x(point.elapsed_seconds) + "," + y(point.altitude_ft_msl);
  const timeStep = tickStep(duration / 60, 12);
  const times = Array.from({ length: Math.floor(duration / 60 / timeStep) + 1 }, (_, i) => i * timeStep);
  const heights = Array.from({ length: Math.round((ceiling - floor) / step) + 1 }, (_, i) => floor + i * step);

  return <Section title="時間–高度断面図" className="time-altitude"
    actions={<Button variant="secondary" onClick={() => window.print()}>A5横で印刷</Button>}>
      <div className="time-altitude-sheet">
        <div className="time-altitude-meta">
          <strong>{profile.project_name}</strong>
          <span>{from} → {to}</span>
          <span>ETD {profile.departure_time.slice(0, 16).replace("T", " ")} JST</span>
        </div>
        {stale && <div role="status" className="time-altitude-stale">再計算前の結果を表示しています。</div>}
        <div className="time-altitude-scroll">
          <svg role="img" aria-label={`時間–高度断面図（${from} → ${to}）`}
            viewBox={`0 0 900 ${bottom + 58}`}>
            {heights.map(height => <g key={height}>
              <line x1={left} x2={right} y1={y(height)} y2={y(height)} />
              <text x={left - 10} y={y(height) + 5} textAnchor="end">{height.toLocaleString("en-US")}</text>
            </g>)}
            {times.map(minutes => <g key={minutes}>
              <line x1={x(minutes * 60)} x2={x(minutes * 60)} y1={top} y2={bottom} />
              <text x={x(minutes * 60)} y={bottom + 22} textAnchor="middle">{+minutes.toPrecision(6)}</text>
            </g>)}
            <text x={left - 4} y={top - 14} textAnchor="end">高度 (ft MSL)</text>
            <text x={(left + right) / 2} y={bottom + 47} textAnchor="middle">経過時間 (分)</text>
            <polygon fill="var(--brand-900)" fillOpacity=".08"
              points={`${left},${bottom} ${points.map(coords).join(" ")} ${right},${bottom}`} />
            {profile.segments.map((segment, i) => <polyline key={i} points={segment.points.map(coords).join(" ")}
              fill="none" stroke="var(--brand-900)" strokeWidth="2.2" strokeLinejoin="round" />)}
            {labels.map(({ point, kind, name, cx, labelX, row, width }, i) => {
              const cy = y(point.altitude_ft_msl);
              const cp = kind === "CHECK_POINT";
              const endpoint = kind === "AIRPORT" || kind === "DESTINATION";
              const baseline = 17 + 22 * row;
              return <g key={i} className="time-altitude-marker">
                <line x1={cx} x2={cx} y1={baseline + 6} y2={cy} strokeDasharray={cp ? "4 3" : undefined} />
                {cp
                  ? <rect x={cx - 4} y={cy - 4} width="8" height="8" transform={`rotate(45 ${cx} ${cy})`} />
                  : <circle cx={cx} cy={cy} r={endpoint ? 4 : 3.5} fill={endpoint ? "var(--brand-900)" : "white"} />}
                <text x={labelX} y={baseline} textAnchor="middle"
                  textLength={width === right - left ? width : undefined} lengthAdjust="spacingAndGlyphs">{name}</text>
              </g>;
            })}
          </svg>
        </div>
        <footer><span>非公式・地上準備用</span><span>NavMate {version}</span></footer>
      </div>
  </Section>;
}
