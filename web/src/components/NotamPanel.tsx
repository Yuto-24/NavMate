import { useEffect, useMemo, useState, useId } from "react";
import { ExternalLink } from "./ExternalLink";
import { notamSnapshotIsStale, notamSourceUrl, screenNotamSnapshot, type FeedSnapshot, type NotamAcquisition } from "../notamFeed";
import { explainNotam, notamDisplayCopy, notamListsAirport, notamPlace, notamValidityText, outsideAirportTimes, type NotamExportEntry, type NotamPlace } from "../notamPresentation";
import { outsideTime, type NotamCandidate, type NotamCoordinate, type NotamFlightWindow } from "../notamRoute";
import type { AirportOption } from "../types";
import { useNotamFeed } from "../useNotamFeed";
import "./NotamPanel.css";

const unavailable = {
  idle: "NOTAM未取得", loading: "NOTAMを取得中", "auth-required": "NOTAMの取得に認証が必要です",
  limited: "取得上限に達しました", failed: "NOTAMを取得できませんでした",
} as const;

export type SelectedNotam = { name: string; detailId: string; place: NotamPlace };
type LocateHandlers = {
  onShow?: (selection: SelectedNotam) => void;
  onRemove?: (detailId: string) => void;
};
type Entry = NotamExportEntry & { needsReview?: boolean; outsideAirportEvents?: boolean };
type SnapshotResult = Extract<NotamAcquisition, { snapshot: FeedSnapshot }>;
const noEntries: readonly Entry[] = [];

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

function entry(notice: NotamCandidate, acquisition: SnapshotResult, fallback?: NotamCoordinate, needsReview?: boolean): Entry {
  return { notice, place: notamPlace(notice, fallback), partial: acquisition.kind === "partial",
    retrieved: acquisition.snapshot.retrievedAtUtc, expires: acquisition.snapshot.expiresAtUtc, needsReview };
}

function NotamNotice({ item, onShow, onRemove }: { item: Entry } & LocateHandlers) {
  const detailId = useId();
  const { notice, place } = item;
  const explanation = explainNotam(notice);
  useEffect(() => () => onRemove?.(detailId), [detailId, notice, onRemove]);
  const canLocate = !!(place.areas.length || place.points.length || place.reference);
  const mapLabel = place.reference ? notamDisplayCopy.airportReference
    : place.areas.some(area => area.source === "text") ? notamDisplayCopy.textArea
    : !place.areas.length && place.points.length ? notamDisplayCopy.coordinate : undefined;
  return <li id={detailId} tabIndex={-1} className="notam-row">
    <div className="notam-description">
      <div className="notam-row-heading">
        <strong>{notice.id}</strong>
        {explanation !== notamDisplayCopy.review && <span>{explanation}</span>}
        {item.needsReview && <span className="notam-review-label">位置要確認</span>}
        {onShow && canLocate && <button type="button" className="notam-map-link"
          onClick={() => onShow({ name: notice.id, place, detailId })}>地図で確認</button>}
      </div>
      <p className="notam-meta">
        {[notamValidityText(notice), notice.validity.schedule, notice.altitudeText, mapLabel].filter(Boolean).join(" · ")}
      </p>
    </div>
    <div className="notam-original" role="group" aria-label="NOTAM原文（E項）">
      <span className="notam-original-label">原文（E項）</span>
      <pre>{notice.text}</pre>
    </div>
  </li>;
}

function Notices({ label, items, onShow, onRemove }: { label: string; items: readonly Entry[] } & LocateHandlers) {
  if (!items.length) return null;
  return <ul className="notam-list" aria-label={label}>{items.map((item, index) =>
    <NotamNotice key={`${item.notice.id}:${index}`} item={item} onShow={onShow} onRemove={onRemove} />)}</ul>;
}

type NotamGroups = {
  active: readonly Entry[]; outOfHours: readonly Entry[]; reference: readonly Entry[];
  uncovered: boolean; stale: boolean;
};

function groupNotams(items: readonly Entry[], snapshot: FeedSnapshot, flight: NotamFlightWindow | undefined,
  stale: boolean): NotamGroups {
  const uncovered = !!flight && (Date.parse(flight.fromUtc) < Date.parse(snapshot.coverage.fromUtc)
    || Date.parse(flight.toUtc) > Date.parse(snapshot.coverage.toUtc));
  const active: Entry[] = [];
  const outOfHours: Entry[] = [];
  const reference: Entry[] = [];
  for (const item of items) {
    const { startUtc, end } = item.notice.validity;
    const reversed = !!startUtc && "utc" in end && Date.parse(end.utc) < Date.parse(startUtc);
    if (reversed) reference.push(item);
    else if (outsideTime(item.notice.validity, flight)) outOfHours.push(item);
    else if (uncovered || stale || !flight || item.needsReview || !startUtc || end.kind === "unknown") reference.push(item);
    else active.push(item);
  }
  return { active, outOfHours, reference, uncovered, stale };
}

function NotamSection({ title, label, acquired, items, flight, retry, onShow, onRemove, onReport }: {
  title: string; label: string; acquired: ReturnType<typeof useNotamFeed>;
  items: readonly Entry[]; flight?: NotamFlightWindow; retry?: () => void;
  onReport: (items: readonly Entry[]) => void;
} & LocateHandlers) {
  const snapshot = "snapshot" in acquired ? acquired.snapshot : undefined;
  const now = useSnapshotClock(snapshot?.expiresAtUtc);
  const stale = !!snapshot && notamSnapshotIsStale(snapshot, now);
  const grouped = useMemo(() => snapshot ? groupNotams(items, snapshot, flight, stale) : null,
    [items, snapshot, flight, stale]);
  const active = grouped?.active ?? noEntries;
  const exportable = useMemo(() => active.filter(item => !item.outsideAirportEvents), [active]);
  useEffect(() => { onReport(exportable); }, [onReport, exportable]);
  const noMatches = !active.length && !grouped?.reference.length && !grouped?.uncovered && !stale
    && !!flight && acquired.kind === "complete";
  return <section className="notam-group" aria-label={label}>
    <h4>{title}</h4>
    {!snapshot || !grouped || !("snapshot" in acquired) ? <div className="notam-status" role="status">
      {!retry ? "空港不明" : unavailable[acquired.kind as keyof typeof unavailable]}
      {retry && acquired.kind !== "loading" && <button type="button" className="notam-map-link" onClick={retry}>再取得</button>}
    </div> : <>
      {(!flight || grouped.uncovered || stale || acquired.kind === "partial" || !!snapshot.refreshFailure
        || snapshot.refreshing || noMatches) && <div className="notam-status" role="status">
        {!flight && <span>飛行時間を確認できません</span>}
        {grouped.uncovered && <span>飛行時間を取得範囲でカバーできていません</span>}
        {stale && <span>鮮度未確認</span>}
        {acquired.kind === "partial" && <span>部分取得</span>}
        {snapshot.refreshing && <span>更新中</span>}
        {snapshot.refreshFailure && <span>{unavailable[snapshot.refreshFailure]}</span>}
        {noMatches && <span>該当なし</span>}
        {retry && stale && !snapshot.refreshing &&
          <button type="button" className="notam-map-link" onClick={retry}>再取得</button>}
      </div>}
      <Notices label={`${label}のNOTAM`} items={active} onShow={onShow} onRemove={onRemove} />
      {grouped.outOfHours.length > 0 && <details className="notam-reference">
        <summary>飛行時間外（{grouped.outOfHours.length}件）</summary>
        <Notices label={`${label}の飛行時間外NOTAM`} items={grouped.outOfHours} onShow={onShow} onRemove={onRemove} />
      </details>}
      {grouped.reference.length > 0 && <details className="notam-reference">
        <summary>適用未確認・参考（{grouped.reference.length}件）</summary>
        <Notices label={`${label}の参考NOTAM`} items={grouped.reference} onShow={onShow} onRemove={onRemove} />
      </details>}
    </>}
  </section>;
}

function AirportNotams({ label, airport, endpoint, planned, returnTime, flight, onShow, onRemove, onReport }: {
  label: string; airport: AirportOption | null; endpoint: string | null; planned?: string;
  returnTime?: string; flight?: NotamFlightWindow; onReport: (items: readonly Entry[]) => void;
} & LocateHandlers) {
  const [attempt, setAttempt] = useState(0);
  const acquired = useNotamFeed(endpoint, !!endpoint, attempt);
  const items = useMemo(() => {
    if (!("snapshot" in acquired)) return noEntries;
    const times = [planned, returnTime].filter((time): time is string => !!time);
    const fallback: NotamCoordinate | undefined = airport ? [airport.latitudeDeg, airport.longitudeDeg] : undefined;
    return acquired.snapshot.notices.map(n => ({
      ...entry(n, acquired, airport && notamListsAirport(n.areaText, airport.icao) ? fallback : undefined),
      outsideAirportEvents: outsideAirportTimes(n.validity, times),
    })).sort((a, b) => Number(a.outsideAirportEvents) - Number(b.outsideAirportEvents));
  }, [acquired, airport, planned, returnTime]);
  return <NotamSection title={airport ? `${label} · ${airport.icao} ${airport.name}` : label} label={label}
    acquired={acquired} items={items} flight={flight} retry={endpoint ? () => setAttempt(x => x + 1) : undefined}
    onReport={onReport} onShow={onShow} onRemove={onRemove} />;
}

export function NotamPanel({ endpoint, airports, airportPath, route, flight, departure, source, onOpenExternalUrl,
  onShow, onRemove, onReport }: {
  endpoint: string | null; airports?: { from: AirportOption | null; to: AirportOption | null };
  airportPath?: (airport: AirportOption | null) => string | null;
  route: readonly NotamCoordinate[]; flight?: NotamFlightWindow; departure?: string;
  source: "fixture" | "archive" | "preview" | "live";
  onOpenExternalUrl: (url: string) => void; onReport?: (items: readonly NotamExportEntry[]) => void;
} & LocateHandlers) {
  const [attempt, setAttempt] = useState(0);
  const [fromItems, setFromItems] = useState(noEntries);
  const [toItems, setToItems] = useState(noEntries);
  const [firItems, setFirItems] = useState(noEntries);
  const state = useNotamFeed(endpoint, !!endpoint, attempt);
  const fir = useMemo(() => {
    if (!("snapshot" in state)) return noEntries;
    // Geographical filtering first. Time filtering belongs to the display groups,
    // so a known out-of-hours notice can still be inspected under its own heading.
    const result = screenNotamSnapshot(state, route, undefined);
    return [...result.relevant.map(({ notice }) => entry(notice, state)),
      ...result.review.map(({ notice }) => entry(notice, state, undefined, true))];
  }, [state, route]);
  const sameAirport = !!(airports?.from && airports.to && airports.from.icao === airports.to.icao);
  const exportItems = useMemo(() => {
    const seen = new Set<string>();
    return [...fromItems, ...(sameAirport ? [] : toItems), ...firItems].filter(item => {
      if (!item.place.areas.length && !item.place.points.length) return false;
      const key = JSON.stringify(item.notice);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [fromItems, toItems, sameAirport, firItems]);
  useEffect(() => { onReport?.(exportItems); }, [exportItems, onReport]);
  useEffect(() => () => onReport?.(noEntries), [onReport]);

  return <section className="notam-panel" aria-label="NOTAM" tabIndex={-1}>
    <header className="notam-header">
      <h3>NOTAM</h3>
      {source !== "live" && <span className="notam-meta">{source === "archive" ? "保存データ・運航使用不可"
        : "架空データ・運航使用不可"}</span>}
      <span className="notam-meta">{notamDisplayCopy.review}</span>
      <ExternalLink href={notamSourceUrl} onOpen={onOpenExternalUrl}>最新情報は航空局SWIMへ</ExternalLink>
    </header>
    {airports && airportPath && <>
      <AirportNotams key={`from:${airports.from?.icao}`} label={sameAirport ? "出発・目的地空港" : "出発空港"}
        airport={airports.from} endpoint={airportPath(airports.from)} planned={departure}
        returnTime={sameAirport ? flight?.toUtc : undefined} flight={flight}
        onShow={onShow} onRemove={onRemove} onReport={setFromItems} />
      {!sameAirport && <AirportNotams key={`to:${airports.to?.icao}`} label="目的地空港" airport={airports.to}
        endpoint={airportPath(airports.to)} planned={flight?.toUtc} flight={flight}
        onShow={onShow} onRemove={onRemove} onReport={setToItems} />}
    </>}
    {endpoint && <NotamSection title="経路沿い（左右各5 NM）" label="経路沿い" acquired={state} items={fir} flight={flight}
      retry={() => setAttempt(value => value + 1)} onShow={onShow} onRemove={onRemove} onReport={setFirItems} />}
  </section>;
}
