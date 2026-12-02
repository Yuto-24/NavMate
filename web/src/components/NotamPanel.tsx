import { useEffect, useMemo, useState, useId } from "react";
import { ExternalLink } from "./ExternalLink";
import { notamSnapshotIsStale, notamSourceUrl, screenNotamSnapshot, type NotamAcquisition } from "../notamFeed";
import { explainNotam, notamDisplayCopy, notamJst, notamListsAirport, notamPlace, notamValidityText, outsideAirportTimes, type NotamExportEntry, type NotamPlace } from "../notamPresentation";
import { type NotamCandidate, type NotamCoordinate, type NotamFlightWindow, type NotamResult } from "../notamRoute";
import type { AirportOption } from "../types";
import { useNotamFeed } from "../useNotamFeed";
import "./NotamPanel.css";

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
} as const;

export type SelectedNotam = { name: string; detailId: string; place: NotamPlace };
type LocateHandlers = {
  onShow?: (selection: SelectedNotam) => void;
  onRemove?: (detailId: string) => void;
};
type Entry = NotamExportEntry & { reason?: Reason };
type Report = { items: readonly Entry[]; expires: string | null };
const noEntries: readonly Entry[] = [];
const noReport: Report = { items: noEntries, expires: null };

function useSnapshotClock(expiry: string | undefined) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!expiry) return;
    const ms = Date.parse(expiry) - Date.now();
    if (ms <= 0) return;
    const timer = window.setTimeout(() => setTick(value => value + 1), ms + 1);
    return () => window.clearTimeout(timer);
  }, [expiry, tick]);
  return Date.now();
}

function entry(notice: NotamCandidate, acquisition: Extract<NotamAcquisition, { snapshot: unknown }>,
  fallback?: NotamCoordinate, reason?: Reason): Entry {
  return { notice, place: notamPlace(notice, fallback), partial: acquisition.kind === "partial",
    retrieved: acquisition.snapshot.retrievedAtUtc, expires: acquisition.snapshot.expiresAtUtc, reason };
}

function NotamNotice({ item, onShow, onRemove }: { item: Entry } & LocateHandlers) {
  const detailId = useId();
  const { notice, place, reason } = item;
  useEffect(() => () => onRemove?.(detailId), [detailId, notice, onRemove]);
  const canLocate = place.areas.length || place.points.length || place.reference;
  return <li><details id={detailId}>
    <summary>{notice.id}{reason && <> · {locations[reason]}</>}</summary>
    <div className="notam-reading">
      <div>
        <p>{explainNotam(notice)}</p>
        <dl>
          <dt>有効期間</dt><dd>{notamValidityText(notice)}</dd>
          {notice.validity.schedule && <><dt>適用時間帯</dt><dd>{notice.validity.schedule}</dd></>}
          {notice.areaText && <><dt>対象地域</dt><dd>{notice.areaText}</dd></>}
          {notice.altitudeText && <><dt>対象高度</dt><dd>{notice.altitudeText}</dd></>}
        </dl>
        {onShow && canLocate ? <button type="button" className="secondary-button"
          onClick={() => onShow({ name: notice.id, place, detailId })}>地図で確認</button> : null}
        {place.reference && <p>{notamDisplayCopy.airportReference}</p>}
        {place.points.length > 0 && <p>{notamDisplayCopy.coordinate} {place.points.length}点</p>}
        {place.areas.some(area => area.source === "text") && <p>{notamDisplayCopy.textArea}</p>}
        {!canLocate && <p>地図で位置を特定できません。</p>}
      </div>
      <div><strong>原文（E項のみ）</strong><pre>{notice.text}</pre></div>
    </div>
  </details></li>;
}

function Notices({ label, items, onShow, onRemove }: {
  label: string; items: readonly Entry[];
} & LocateHandlers) {
  if (!items.length) return null;
  return <ul aria-label={label}>{items.map((item, index) =>
    <NotamNotice key={`${item.notice.id}:${index}`} item={item} onShow={onShow} onRemove={onRemove} />)}</ul>;
}

function within(acquisition: Extract<NotamAcquisition, { snapshot: unknown }>, flight?: NotamFlightWindow) {
  const { coverage } = acquisition.snapshot;
  return !!flight && Date.parse(flight.fromUtc) >= Date.parse(coverage.fromUtc)
    && Date.parse(flight.toUtc) <= Date.parse(coverage.toUtc);
}

function statusNotes(state: Extract<NotamAcquisition, { snapshot: unknown }>, stale: boolean, outside: boolean) {
  return <>
    {state.kind === "partial" && <div>すべてのNOTAMを取得できていない可能性があります。</div>}
    {stale && <div>取得データが最新か確認できません。</div>}
    {outside && <div>飛行予定時刻が取得対象期間に収まっていません。</div>}
    {state.snapshot.refreshing && <div>NOTAMを更新中</div>}
    {state.snapshot.refreshFailure && <div>{unavailable[state.snapshot.refreshFailure]}</div>}
  </>;
}

function AirportNotams({ label, airport, endpoint, planned, returnTime, roundTrip, onShow, onRemove, onReport }: {
  label: string; airport: AirportOption | null; endpoint: string | null; planned?: string;
  returnTime?: string; roundTrip?: boolean; onReport: (report: Report) => void;
} & LocateHandlers) {
  const [retry, setRetry] = useState(0);
  const acquired = useNotamFeed(endpoint, !!endpoint, retry);
  const snapshot = "snapshot" in acquired ? acquired.snapshot : undefined;
  const now = useSnapshotClock(snapshot?.expiresAtUtc);
  const stale = !!snapshot && notamSnapshotIsStale(snapshot, now);
  const times = useMemo(() => [planned, returnTime].filter((time): time is string => !!time),
    [planned, returnTime]);
  const known = times.length === (roundTrip ? 2 : 1);
  const outside = "snapshot" in acquired && times.some(time => !within(acquired, { fromUtc: time, toUtc: time }));
  const covers = known && !outside;
  const items = useMemo(() => {
    if (!("snapshot" in acquired)) return noEntries;
    const fallback: NotamCoordinate | undefined = airport ? [airport.latitudeDeg, airport.longitudeDeg] : undefined;
    return acquired.snapshot.notices.map(n => entry(n, acquired,
      airport && notamListsAirport(n.areaText, airport.icao) ? fallback : undefined))
      .sort((a, b) => Number(outsideAirportTimes(a.notice.validity, times)) - Number(outsideAirportTimes(b.notice.validity, times)));
  }, [acquired, airport, times]);
  const report = useMemo<Report>(() => !snapshot || stale || outside ? noReport : {
    expires: snapshot.expiresAtUtc, items: items.filter(item => !known || !outsideAirportTimes(item.notice.validity, times)),
  }, [outside, items, known, times, snapshot, stale]);
  useEffect(() => { onReport(report); }, [onReport, report]);
  return <section className="notam-airport" aria-label={label}>
    <h4>{label}{airport && ` · ${airport.icao} ${airport.name}`}</h4>
    {!endpoint ? <p role="status">空港を特定できないためNOTAMを取得できません。</p>
      : !("snapshot" in acquired) ? <p role="status">{unavailable[acquired.kind]}</p> : <>
        <div role="status">{statusNotes(acquired, stale, outside)}
          {!known && <div>予定時刻が未確定です。</div>}
          <div>{!items.length && (stale || !covers || acquired.kind === "partial")
            ? "NOTAM件数は未確認" : `取得できたNOTAM ${items.length}件`}</div></div>
        <p>取得日時：{notamJst(acquired.snapshot.retrievedAtUtc)}</p>
        <Notices label={`${label}のNOTAM`} items={items} onShow={onShow} onRemove={onRemove} />
      </>}
    {endpoint && acquired.kind !== "loading" && (!snapshot || stale) &&
      <button type="button" className="secondary-button" onClick={() => setRetry(x => x + 1)}>再取得</button>}
  </section>;
}

export function NotamPanel({ endpoint, airports, airportPath, route, flight, departure, source, onOpenExternalUrl,
  onShow, onRemove, onReport }: {
  endpoint: string | null;
  airports?: { from: AirportOption | null; to: AirportOption | null };
  airportPath?: (airport: AirportOption | null) => string | null;
  route: readonly NotamCoordinate[];
  flight: NotamFlightWindow | undefined;
  departure?: string;
  source: "fixture" | "archive" | "preview" | "live";
  onOpenExternalUrl: (url: string) => void;
  onReport?: (items: readonly NotamExportEntry[]) => void;
} & LocateHandlers) {
  const [opened, setOpened] = useState(false);
  const [requested, setRequested] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [fromReport, setFromReport] = useState(noReport);
  const [toReport, setToReport] = useState(noReport);
  const archived = source === "archive" || source === "fixture";
  const state = useNotamFeed(endpoint, requested, generation);
  const snapshot = "snapshot" in state ? state.snapshot : undefined;
  const now = useSnapshotClock(snapshot?.expiresAtUtc);
  const stale = !!snapshot && notamSnapshotIsStale(snapshot, now);
  const screened = useMemo(() => "snapshot" in state ? screenNotamSnapshot(state, route, flight) : null,
    [state, route, flight]);
  const relevant = useMemo(() => screened && "snapshot" in state
    ? screened.relevant.map(({ notice }) => entry(notice, state)) : noEntries, [screened, state]);
  const review = useMemo(() => screened && "snapshot" in state
    ? screened.review.map(({ notice, result }) => entry(notice, state, undefined,
      result.kind === "manual-review" ? result.reason : undefined)) : noEntries, [screened, state]);
  const sameAirport = !!(airports?.from && airports.to && airports.from.icao === airports.to.icao);
  const exportItems = useMemo(() => {
    const seen = new Set<string>();
    const records = [...fromReport.items, ...(sameAirport ? [] : toReport.items),
      ...(!stale && !screened?.outsideCoverage ? [...relevant, ...review] : [])];
    return records.filter(item => {
      if (!item.place.areas.length && !item.place.points.length) return false;
      const key = JSON.stringify(item.notice);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [fromReport.items, toReport.items, sameAirport, relevant, review, screened?.outsideCoverage, stale]);
  useEffect(() => { onReport?.(exportItems); }, [exportItems, onReport]);
  useEffect(() => () => onReport?.(noEntries), [onReport]);

  return <section className="aip-layer-control notam-panel" aria-label="NOTAM">
    <div className="notam-panel-content">
      <h3>NOTAM</h3>
      <ExternalLink href={notamSourceUrl} onOpen={onOpenExternalUrl}>航空局SWIM（S2019）公式サービス概要</ExternalLink>
      {source !== "live" && <p>{source === "archive" ? "検証用の過去データです。運航には使えません。"
        : "試用の架空データです。運航には使えません。"}</p>}
      <p>飛行前に公式の最新NOTAMを別途確認してください。</p>
      {airports && airportPath && <>
        <AirportNotams key={`from:${airports.from?.icao}`} label={sameAirport ? "出発・目的地空港" : "出発空港"}
          airport={airports.from} endpoint={airportPath(airports.from)} planned={departure}
          roundTrip={sameAirport} returnTime={sameAirport ? flight?.toUtc : undefined}
          onShow={onShow} onRemove={onRemove} onReport={setFromReport} />
        {!sameAirport && <AirportNotams key={`to:${airports.to?.icao}`} label="目的地空港" airport={airports.to}
          endpoint={airportPath(airports.to)} planned={flight?.toUtc} onShow={onShow} onRemove={onRemove} onReport={setToReport} />}
      </>}
      {endpoint && <details onToggle={event => {
        const open = event.currentTarget.open;
        setOpened(open);
        if (open && !archived) {
          if (requested && stale) setGeneration(value => value + 1);
          setRequested(true);
        }
      }}>
        <summary>{archived ? "NOTAM（経路の左右各5 NM）" : "経路沿い（左右各5 NM）"}</summary>
        <button type="button" className="secondary-button" disabled={state.kind === "loading"}
          onClick={() => { setRequested(true); setGeneration(value => value + 1); }}>
          {state.kind === "idle" ? "取得" : "再取得"}</button>
        {opened && (snapshot && screened && "snapshot" in state ? <>
          <div role="status">
            {statusNotes(state, stale, screened.outsideCoverage)}
            {!flight && <div>飛行予定時刻が未確定のため絞り込みなし</div>}
            <div>{(state.kind === "partial" || stale || screened.outsideCoverage) && "取得できた範囲："}関連 {screened.relevant.length}件・要確認 {screened.review.length}件</div>
          </div>
          <p>取得日時：{notamJst(snapshot.retrievedAtUtc)}<br />
            取得対象期間：{notamJst(snapshot.coverage.fromUtc)} ～ {notamJst(snapshot.coverage.toUtc)}</p>
          {!relevant.length && !review.length && state.kind === "complete" && !stale && !screened.outsideCoverage
            && <p>取得した範囲に経路関連のNOTAMは見つかりませんでした。</p>}
          <Notices label="経路に関連するNOTAM" items={relevant} onShow={onShow} onRemove={onRemove} />
          {!!review.length && <details><summary>位置などを要確認（{screened.review.length}件）</summary>
            <Notices label="位置などを要確認のNOTAM" items={review} onShow={onShow} onRemove={onRemove} /></details>}
        </> : !("snapshot" in state) && <p role="status">{unavailable[state.kind]}</p>)}
      </details>}
    </div>
  </section>;
}
