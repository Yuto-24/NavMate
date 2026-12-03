import { useEffect, useMemo, useState, useId } from "react";
import { ExternalLink as LinkIcon, MapPin } from "lucide-react";
import { ExternalLink } from "./ExternalLink";
import { notamSnapshotIsStale, notamSourceUrl, screenNotamSnapshot, type FeedSnapshot, type NotamAcquisition } from "../notamFeed";
import { explainNotam, notamPlace, notamDisplayValidity, outsideAirportTimes, type NotamExportEntry, type NotamPlace } from "../notamPresentation";
import { outsideTime, type NotamCandidate, type NotamCoordinate, type NotamFlightWindow } from "../notamRoute";
import type { AirportOption } from "../types";
import { useNotamFeed } from "../useNotamFeed";
import "./NotamPanel.css";

const copy = {
  heading: "NOTAM",
  original: "原文",
  map: "の位置を地図で表示",
  airport: "空港不明",
  route: "経路沿い",
  reference: "要確認",
  unconfirmed: "確認不可",
  partial: "一部取得",
  zero: "該当なし",
  loading: "取得中",
  failed: "取得できません",
  retry: "再取得",
  source: "航空局SWIM",
  demo: "架空データ・運航使用不可",
  archive: "保存データ・運航使用不可",
} as const;

export type LocatedNotam = { name: string; detailId: string; place: NotamPlace; notice: NotamCandidate };
type OnShow = (selection: LocatedNotam) => void;
type Entry = NotamExportEntry & { rowIndex: number; needsReview?: boolean; outsideAirportEvents?: boolean };
type SectionReport = { exportable: readonly Entry[]; located: readonly LocatedNotam[] };
const emptyReport: SectionReport = { exportable: [], located: [] };

function locate(item: Entry, sectionId: string): LocatedNotam {
  return { name: item.notice.id, detailId: `${sectionId}-${item.rowIndex}`, place: item.place, notice: item.notice };
}

function hasLocation(item: Entry) {
  return item.place.areas.length > 0 || item.place.points.length > 0;
}
type SnapshotResult = Extract<NotamAcquisition, { snapshot: FeedSnapshot }>;
const noEntries: readonly Entry[] = [];

// On desktop leave the page and the map where they are, even when the list is tall.
export function scrollToNotam(target: HTMLElement, block: "start" | "nearest") {
  const pane = target.closest<HTMLElement>(".planning-pane-scroll");
  if (!pane || !window.matchMedia("(min-width: 701px)").matches) {
    target.scrollIntoView({ block });
    return;
  }
  const row = target.getBoundingClientRect();
  const frame = pane.getBoundingClientRect();
  if (block === "start" || row.top < frame.top || row.height >= frame.height) {
    pane.scrollTop += row.top - frame.top;
  } else if (row.bottom > frame.bottom) {
    pane.scrollTop += row.bottom - frame.bottom;
  }
}

export function focusCalculatedNotam(target: HTMLElement): (() => void) | undefined {
  target.focus({ preventScroll: true });
  const pane = target.closest<HTMLElement>(".planning-pane-scroll");
  if (!pane || !window.matchMedia("(min-width: 701px)").matches) {
    scrollToNotam(target, "start");
    return;
  }
  const preceding = target.previousElementSibling;
  const heading = preceding instanceof HTMLElement && preceding.classList.contains("aip-layer-control")
    ? preceding : target;
  scrollToNotam(heading, "start");
  // A loading panel can be too short to reach the top of the scrollport. Retry
  // as its entries arrive, unless the reader has already taken control.
  if (heading.getBoundingClientRect().top <= pane.getBoundingClientRect().top + 1) return;
  const events = ["wheel", "pointerdown", "keydown", "touchstart"] as const;
  const observer = new ResizeObserver(() => {
    if (document.activeElement === target && window.matchMedia("(min-width: 701px)").matches) {
      scrollToNotam(heading, "start");
      if (heading.getBoundingClientRect().top > pane.getBoundingClientRect().top + 1) return;
    }
    stop();
  });
  const stop = () => {
    observer.disconnect();
    for (const event of events) pane.removeEventListener(event, stop);
  };
  for (const event of events) pane.addEventListener(event, stop, { passive: true });
  observer.observe(target);
  return stop;
}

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

function entry(notice: NotamCandidate, acquisition: SnapshotResult, rowIndex: number, needsReview?: boolean): Entry {
  return { notice, place: notamPlace(notice), partial: acquisition.kind === "partial",
    retrieved: acquisition.snapshot.retrievedAtUtc, expires: acquisition.snapshot.expiresAtUtc, rowIndex, needsReview };
}

function NotamNotice({ item, sectionId, onShow }: { item: Entry; sectionId: string; onShow: OnShow }) {
  const { notice } = item;
  const location = locate(item, sectionId);
  const explanation = explainNotam(notice);
  const src = notice.source;
  const before = src && (["a", "b", "c", "d"] as const).flatMap(key =>
    src[key] ? [`${key.toUpperCase()}) ${src[key]}`] : []);
  const after = src && (["f", "g"] as const).flatMap(key =>
    src[key] ? [`${key.toUpperCase()}) ${src[key]}`] : []);
  const period = notamDisplayValidity(notice);
  const metadata = [!src?.d && notice.validity.schedule,
    !src?.f && !src?.g && notice.altitudeText].filter(Boolean).join(" · ");
  return <li id={location.detailId} tabIndex={-1} className="notam-row">
    <div className="notam-description">
      <div className="notam-row-heading">
        <strong>{notice.id}</strong>
        {hasLocation(item) && <button type="button" className="notam-pin" aria-label={`${notice.id}${copy.map}`}
          title={`${notice.id}${copy.map}`} onClick={() => onShow(location)}>
          <MapPin aria-hidden="true" size={17} />
        </button>}
      </div>
      {explanation && <p className="notam-explanation">{explanation}</p>}
      {period && <pre className="notam-validity">{period}</pre>}
      {metadata && <p className="notam-meta">{metadata}</p>}
    </div>
    <div className="notam-original" role="group" aria-label={copy.original}>
      <div className="notam-item-line notam-source-head">
        <span className="notam-original-label">{copy.original}</span>
        {src && <span className="notam-received-header">{src.header}</span>}
        {src?.q && <span className="notam-received-q">Q) {src.q}</span>}
      </div>
      {!!before?.length && <div className="notam-item-line">{before.map(value => <span key={value}>{value}</span>)}</div>}
      <pre>{src ? `E) ${notice.text}` : notice.text}</pre>
      {!!after?.length && <div className="notam-item-line">{after.map(value => <span key={value}>{value}</span>)}</div>}
    </div>
  </li>;
}

function Notices({ label, items, sectionId, onShow }: {
  label: string; items: readonly Entry[]; sectionId: string; onShow: OnShow;
}) {
  if (!items.length) return null;
  return <ul className="notam-list" aria-label={label}>{items.map(item =>
    <NotamNotice key={item.rowIndex} item={item} sectionId={sectionId} onShow={onShow} />)}</ul>;
}

type NotamGroups = {
  active: readonly Entry[]; reference: readonly Entry[];
  uncovered: boolean; stale: boolean;
};

function groupNotams(items: readonly Entry[], snapshot: FeedSnapshot, flight: NotamFlightWindow | undefined,
  stale: boolean): NotamGroups {
  const uncovered = !!flight && (Date.parse(flight.fromUtc) < Date.parse(snapshot.coverage.fromUtc)
    || Date.parse(flight.toUtc) > Date.parse(snapshot.coverage.toUtc));
  const active: Entry[] = [];
  const reference: Entry[] = [];
  for (const item of items) {
    const { startUtc, end } = item.notice.validity;
    const reversed = !!startUtc && "utc" in end && Date.parse(end.utc) < Date.parse(startUtc);
    if (reversed) reference.push(item);
    else if (outsideTime(item.notice.validity, flight)) continue;
    else if (uncovered || stale || !flight || item.needsReview || !startUtc || end.kind === "unknown") reference.push(item);
    else active.push(item);
  }
  return { active, reference, uncovered, stale };
}

function NotamSection({ title, label, acquired, items, flight, retry, savedPreview, collapsible, onShow, onReport }: {
  title: string; label: string; acquired: ReturnType<typeof useNotamFeed>;
  items: readonly Entry[]; flight?: NotamFlightWindow; retry?: () => void; savedPreview?: boolean; collapsible?: boolean;
  onShow: OnShow; onReport: (report: SectionReport) => void;
}) {
  const sectionId = useId();
  const snapshot = "snapshot" in acquired ? acquired.snapshot : undefined;
  const now = useSnapshotClock(savedPreview ? undefined : snapshot?.expiresAtUtc);
  // The isolated airport preview reproduces the saved result as of retrieval.
  const stale = !savedPreview && !!snapshot && notamSnapshotIsStale(snapshot, now);
  const grouped = useMemo(() => snapshot ? groupNotams(items, snapshot, flight, stale) : null,
    [items, snapshot, flight, stale]);
  const active = grouped?.active ?? noEntries;
  const report = useMemo<SectionReport>(() => grouped ? {
    exportable: grouped.active.filter(item => !item.outsideAirportEvents),
    located: [...grouped.active, ...grouped.reference].filter(hasLocation).map(item => locate(item, sectionId)),
  } : emptyReport, [grouped, sectionId]);
  useEffect(() => { onReport(report); }, [onReport, report]);
  const noMatches = !active.length && !grouped?.reference.length && !grouped?.uncovered && !stale
    && !!flight && acquired.kind === "complete" && !snapshot?.refreshing && !snapshot?.refreshFailure;
  const status = !snapshot ? (acquired.kind === "loading" ? copy.loading : retry ? copy.failed : null)
    : snapshot.refreshing ? copy.loading
    : snapshot.refreshFailure ? copy.failed
    : noMatches ? copy.zero
    : (!flight || grouped?.uncovered || stale || (acquired.kind === "partial" && !active.length))
      ? (grouped?.reference.length ? null : copy.unconfirmed)
      : acquired.kind === "partial" ? copy.partial : null;
  const canRetry = retry && (!snapshot ? acquired.kind !== "loading" : stale && !snapshot.refreshing);
  const controls = <>
    {status && <span className="notam-status" role="status">{status}</span>}
    {canRetry && <button type="button" className="notam-retry" onClick={retry}>{copy.retry}</button>}
  </>;
  const lists = <>
    <Notices label={copy.heading} items={active} sectionId={sectionId} onShow={onShow} />
    {!!grouped?.reference.length && <div className="notam-reference">
      <h5>{copy.reference}（{grouped.reference.length}件）</h5>
      <Notices label={copy.reference} items={grouped.reference} sectionId={sectionId} onShow={onShow} />
    </div>}
  </>;
  return <section className="notam-group" aria-label={label}>
    {collapsible ? <details className="notam-airport-group" open>
      <summary><h4>{title}</h4></summary>
      {(status || canRetry) && <div className="notam-group-header">{controls}</div>}
      {lists}
    </details> : <>
      <header className="notam-group-header"><h4>{title}</h4>{controls}</header>
      {lists}
    </>}
  </section>;
}

function AirportNotams({ label, airport, endpoint, planned, returnTime, flight, savedPreview, onShow, onReport }: {
  label: string; airport: AirportOption | null; endpoint: string | null; planned?: string;
  returnTime?: string; flight?: NotamFlightWindow; savedPreview?: boolean;
  onShow: OnShow; onReport: (report: SectionReport) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const acquired = useNotamFeed(endpoint, !!endpoint, attempt);
  const items = useMemo(() => {
    if (!("snapshot" in acquired)) return noEntries;
    const times = [planned, returnTime].filter((time): time is string => !!time);
    return acquired.snapshot.notices.map((n, index) => ({
      ...entry(n, acquired, index),
      outsideAirportEvents: outsideAirportTimes(n.validity, times),
    })).sort((a, b) => Number(a.outsideAirportEvents) - Number(b.outsideAirportEvents));
  }, [acquired, planned, returnTime]);
  return <NotamSection title={airport?.icao ?? copy.airport} label={label} collapsible
    acquired={acquired} items={items} flight={flight} savedPreview={savedPreview} retry={endpoint ? () => setAttempt(x => x + 1) : undefined}
    onReport={onReport} onShow={onShow} />;
}

export function NotamPanel({ endpoint, airports, airportPath, route, flight, departure, source, onOpenExternalUrl,
  onShow, onMapReport, onReport }: {
  endpoint: string | null; airports?: { from: AirportOption | null; to: AirportOption | null };
  airportPath?: (airport: AirportOption | null) => string | null;
  route: readonly NotamCoordinate[]; flight?: NotamFlightWindow; departure?: string;
  source: "fixture" | "archive" | "airport-review" | "preview" | "live";
  onOpenExternalUrl: (url: string) => void; onReport?: (items: readonly NotamExportEntry[]) => void;
  onShow: OnShow; onMapReport: (items: readonly LocatedNotam[]) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [fromItems, setFromItems] = useState(emptyReport);
  const [toItems, setToItems] = useState(emptyReport);
  const [firItems, setFirItems] = useState(emptyReport);
  const state = useNotamFeed(endpoint, !!endpoint, attempt);
  const fir = useMemo(() => {
    if (!("snapshot" in state)) return noEntries;
    // Filter geography first and drop dates that are provably outside the flight in the display groups.
    const result = screenNotamSnapshot(state, route, undefined);
    return [...result.relevant.map(({ notice }, index) => entry(notice, state, index)),
      ...result.review.map(({ notice }, index) => entry(notice, state, result.relevant.length + index, true))];
  }, [state, route]);
  const sameAirport = !!(airports?.from && airports.to && airports.from.icao === airports.to.icao);
  const reports = useMemo(() => [fromItems, ...(sameAirport ? [] : [toItems]), firItems],
    [fromItems, toItems, sameAirport, firItems]);
  const mapItems = useMemo(() => reports.flatMap(report => report.located), [reports]);
  useEffect(() => { onMapReport(mapItems); }, [mapItems, onMapReport]);
  useEffect(() => () => onMapReport([]), [onMapReport]);
  const exportItems = useMemo(() => {
    const seen = new Set<string>();
    return reports.flatMap(report => report.exportable).filter(item => {
      if (!item.place.areas.length && !item.place.points.length) return false;
      const key = JSON.stringify(item.notice);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [reports]);
  useEffect(() => { onReport?.(exportItems); }, [exportItems, onReport]);
  useEffect(() => () => onReport?.(noEntries), [onReport]);

  return <section id="calculation-notam" className="notam-panel" aria-label={copy.heading} tabIndex={-1}>
    <header className="notam-header">
      <h3>{copy.heading}</h3>
      {source !== "live" && <span className="notam-meta">{source === "archive" || source === "airport-review" ? copy.archive : copy.demo}</span>}
      <ExternalLink href={notamSourceUrl} onOpen={onOpenExternalUrl}>{copy.source}<LinkIcon size={13} aria-hidden="true" /></ExternalLink>
    </header>
    {airports && airportPath && <>
      <AirportNotams key={`from:${airports.from?.icao}`} label={sameAirport ? "出発・目的地空港" : "出発空港"}
        airport={airports.from} endpoint={airportPath(airports.from)} planned={departure}
        returnTime={sameAirport ? flight?.toUtc : undefined} flight={flight} savedPreview={source === "airport-review"}
        onShow={onShow} onReport={setFromItems} />
      {!sameAirport && <AirportNotams key={`to:${airports.to?.icao}`} label="目的地空港" airport={airports.to}
        endpoint={airportPath(airports.to)} planned={flight?.toUtc} flight={flight} savedPreview={source === "airport-review"}
        onShow={onShow} onReport={setToItems} />}
    </>}
    {endpoint && <NotamSection title={copy.route} label={copy.route} acquired={state} items={fir} flight={flight}
      retry={() => setAttempt(value => value + 1)} onShow={onShow} onReport={setFirItems} />}
  </section>;
}
