import { useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink } from "./ExternalLink";
import { fetchNotamSnapshot, notamSnapshotIsStale, notamSourceUrl, screenNotamSnapshot, type NotamAcquisition } from "../notamFeed";
import type { NotamCandidate, NotamCoordinate, NotamFlightWindow, NotamResult, NotamValidity } from "../notamRoute";
import "./NotamPanel.css";

type PanelState = { kind: "idle" | "loading" } | NotamAcquisition;
type Reason = Extract<NotamResult, { kind: "manual-review" }>["reason"];
const locations: Record<Reason, string> = {
  missing: "位置不明",
  unsupported: "位置を判定できない形状",
  aerodrome: "空港関連",
  "navigation-aid": "航法援助施設関連",
  "wide-area": "広域",
  boundary: "経路範囲の境界付近",
  "geometry-limit": "上限のため位置未判定",
};
const unavailable = {
  idle: "NOTAM未取得",
  loading: "NOTAMを取得中",
  "auth-required": "NOTAMの取得に認証が必要です",
  limited: "取得上限に達しました",
  failed: "NOTAMを取得できませんでした",
} satisfies Record<"idle" | "loading" | "auth-required" | "limited" | "failed", string>;

function showUtc(value: string): string {
  return value.replace("T", " ").replace(/(?:\.000)?Z$/, " UTC");
}

function validityEnd(end: NotamValidity["end"]): string {
  if (end.kind === "fixed") return showUtc(end.utc);
  if (end.kind === "estimated") return `${showUtc(end.utc)}（EST）`;
  return end.kind === "permanent" ? "PERM" : "不明";
}

function NotamNotice({ notice, result }: { notice: NotamCandidate; result: NotamResult }) {
  const { startUtc, end, schedule } = notice.validity;
  return <li>
    <details>
      <summary>
        {notice.id}
        {result.kind === "manual-review" && <> · {locations[result.reason]}</>}
      </summary>
      <dl>
        <dt>有効期間</dt><dd>{startUtc ? showUtc(startUtc) : "不明"} ～ {validityEnd(end)}</dd>
        {schedule && <><dt>適用時間帯</dt><dd>{schedule}</dd></>}
        {notice.areaText && <><dt>対象地域</dt><dd>{notice.areaText}</dd></>}
        {notice.altitudeText && <><dt>対象高度</dt><dd>{notice.altitudeText}</dd></>}
      </dl>
      <pre>{notice.text}</pre>
    </details>
  </li>;
}

export function NotamPanel({ endpoint, route, flight, source, onOpenExternalUrl }: {
  endpoint: string;
  source: "fixture" | "archive";
  route: readonly NotamCoordinate[];
  flight: NotamFlightWindow | undefined;
  onOpenExternalUrl: (url: string) => void;
}) {
  const [state, setState] = useState<PanelState>({ kind: "idle" });
  const [clock, setClock] = useState(() => Date.now());
  const requestRef = useRef<AbortController | null>(null);
  useEffect(() => () => {
    requestRef.current?.abort();
    requestRef.current = null;
  }, []);
  const snapshot = "snapshot" in state ? state.snapshot : null;
  const stale = snapshot && notamSnapshotIsStale(snapshot, clock);

  useEffect(() => {
    if (!snapshot) return;
    const delay = Date.parse(snapshot.expiresAtUtc) - Date.now();
    if (delay <= 0 || delay > 2_147_483_647) return;
    const timer = globalThis.setTimeout(() => setClock(Date.now()), delay + 1);
    return () => globalThis.clearTimeout(timer);
  }, [snapshot]);
  // Expiry changes only the labels; do not rerun spatial filtering on a clock tick.
  const fromUtc = flight?.fromUtc;
  const toUtc = flight?.toUtc;
  const screened = useMemo(() => "snapshot" in state ? screenNotamSnapshot(
    state, route, fromUtc && toUtc ? { fromUtc, toUtc } : undefined,
  ) : null, [state, route, fromUtc, toUtc]);
  const refresh = async () => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    const timer = globalThis.setTimeout(() => controller.abort(), 10_000);
    setState({ kind: "loading" });
    try {
      const next = await fetchNotamSnapshot(endpoint, controller.signal);
      if (requestRef.current !== controller) return;
      setClock(Date.now());
      setState(next);
    } finally { globalThis.clearTimeout(timer); }
  };

  return <details className="aip-layer-control notam-panel">
    <summary>NOTAM（経路の左右各5 NM）</summary>
    <div className="notam-panel-content">
      <div className="notam-panel-controls">
        <button type="button" className="secondary-button" disabled={state.kind === "loading"}
          onClick={() => void refresh()}>{state.kind === "idle" ? "取得" : "再取得"}</button>
        <ExternalLink href={notamSourceUrl} onOpen={onOpenExternalUrl}>航空局SWIM（S2019）公式サービス概要</ExternalLink>
      </div>
      <p>{source === "archive" ? "検証用の過去データです。運航には使えません。"
        : "試用の架空データです。運航には使えません。"}</p>
      <p>飛行前に公式の最新NOTAMを別途確認してください。</p>
      {"snapshot" in state && screened ? <>
        <div role="status">
          {state.kind === "partial" && <div>すべてのNOTAMを取得できていない可能性があります。</div>}
          {stale && <div>取得データが最新か確認できません。</div>}
          {screened.outsideCoverage && <div>飛行予定時刻が取得対象期間に収まっていません。</div>}
          {!flight && <div>飛行予定時刻が未確定のため絞り込みなし</div>}
          <div>{(state.kind === "partial" || stale || screened.outsideCoverage) && "取得できた範囲："}関連 {screened.relevant.length}件・要確認 {screened.review.length}件</div>
        </div>
        <p>取得日時：{showUtc(state.snapshot.retrievedAtUtc)}<br />
          取得対象期間：{showUtc(state.snapshot.coverage.fromUtc)} ～ {showUtc(state.snapshot.coverage.toUtc)}</p>
        {screened.relevant.length === 0 && screened.review.length === 0 && state.kind === "complete"
          && !stale && !screened.outsideCoverage && <p>取得した範囲に経路関連のNOTAMは見つかりませんでした。</p>}
        {screened.relevant.length > 0 && <ul aria-label="経路に関連するNOTAM">{screened.relevant.map(({ notice, result }, i) =>
          <NotamNotice key={`${notice.id}:${i}`} notice={notice} result={result} />)}</ul>}
        {screened.review.length > 0 && <details>
          <summary>位置などを要確認（{screened.review.length}件）</summary>
          <ul aria-label="位置などを要確認のNOTAM">{screened.review.map(({ notice, result }, i) =>
            <NotamNotice key={`${notice.id}:${i}`} notice={notice} result={result} />)}</ul>
        </details>}
      </> : !("snapshot" in state) && <p role="status">{unavailable[state.kind]}</p>}
    </div>
  </details>;
}
