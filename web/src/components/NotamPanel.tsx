import { useEffect, useMemo, useState, useId } from "react";
import { ExternalLink as LinkIcon, MapPin } from "lucide-react";
import { ExternalLink } from "./ExternalLink";
import { notamSnapshotIsStale, notamSourceUrl, screenNotamSnapshot, type FeedSnapshot, type NotamAcquisition } from "../notamFeed";
import { explainNotam, notamPlace, notamDisplayValidity, notamPeriodCopy, outsideAirportTimes, type NotamExportEntry, type NotamPlace } from "../notamPresentation";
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

export type SelectedNotam = { name: string; detailId: string; place: NotamPlace };
type LocateHandlers = {
  onShow?: (selection: SelectedNotam) => void;
  onRemove?: (detailId: string) => void;
};
type Entry = NotamExportEntry & { needsReview?: boolean; outsideAirportEvents?: boolean };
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

function entry(notice: NotamCandidate, acquisition: SnapshotResult, needsReview?: boolean): Entry {
  return { notice, place: notamPlace(notice), partial: acquisition.kind === "partial",
    retrieved: acquisition.snapshot.retrievedAtUtc, expires: acquisition.snapshot.expiresAtUtc, needsReview };
}

function NotamNotice({ item, onShow, onRemove }: { item: Entry } & LocateHandlers) {
  const detailId = useId();
  const { notice, place } = item;
  const explanation = explainNotam(notice);
  useEffect(() => () => onRemove?.(detailId), [detailId, notice, onRemove]);
  const canLocate = !!(place.areas.length || place.points.length);
  const src = notice.source;
  const before = src && (["a", "b", "c", "d"] as const).flatMap(key =>
    src[key] ? [`${key.toUpperCase()}) ${src[key]}`] : []);
  const after = src && (["f", "g"] as const).flatMap(key =>
    src[key] ? [`${key.toUpperCase()}) ${src[key]}`] : []);
  const period = notamDisplayValidity(notice);
  const metadata = [!src?.d && notice.validity.schedule,
    !src?.f && !src?.g && notice.altitudeText].filter(Boolean).join(" · ");
  return <li id={detailId} tabIndex={-1} className="notam-row">
    <div className="notam-description">
      <div className="notam-row-heading">
        <strong>{notice.id}</strong>
        {onShow && canLocate && <button type="button" className="notam-pin" aria-label={`${notice.id}${copy.map}`}
          title={`${notice.id}${copy.map}`} onClick={() => onShow({ name: notice.id, place, detailId })}>
          <MapPin aria-hidden="true" size={17} />
        </button>}
      </div>
      {explanation && <p className="notam-explanation">{explanation}</p>}
      {period && <div className="notam-period">
        <pre className="notam-validity">{period}</pre>
        <span className="notam-meta">{notamPeriodCopy.zone}</span>
      </div>}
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

function Notices({ label, items, onShow, onRemove }: { label: string; items: readonly Entry[] } & LocateHandlers) {
  if (!items.length) return null;
  return <ul className="notam-list" aria-label={label}>{items.map((item, index) =>
    <NotamNotice key={`${item.notice.id}:${index}`} item={item} onShow={onShow} onRemove={onRemove} />)}</ul>;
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

function NotamSection({ title, label, acquired, items, flight, retry, savedPreview, onShow, onRemove, onReport }: {
  title: string; label: string; acquired: ReturnType<typeof useNotamFeed>;
  items: readonly Entry[]; flight?: NotamFlightWindow; retry?: () => void; savedPreview?: boolean;
  onReport: (items: readonly Entry[]) => void;
} & LocateHandlers) {
  const snapshot = "snapshot" in acquired ? acquired.snapshot : undefined;
  const now = useSnapshotClock(savedPreview ? undefined : snapshot?.expiresAtUtc);
  // The isolated airport preview reproduces the saved result as of retrieval.
  const stale = !savedPreview && !!snapshot && notamSnapshotIsStale(snapshot, now);
  const grouped = useMemo(() => snapshot ? groupNotams(items, snapshot, flight, stale) : null,
    [items, snapshot, flight, stale]);
  const active = grouped?.active ?? noEntries;
  const exportable = useMemo(() => active.filter(item => !item.outsideAirportEvents), [active]);
  useEffect(() => { onReport(exportable); }, [onReport, exportable]);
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
  return <section className="notam-group" aria-label={label}>
    <header className="notam-group-header">
      <h4>{title}</h4>
      {status && <span className="notam-status" role="status">{status}</span>}
      {canRetry && <button type="button" className="notam-retry" onClick={retry}>{copy.retry}</button>}
    </header>
    <Notices label={copy.heading} items={active} onShow={onShow} onRemove={onRemove} />
    {!!grouped?.reference.length && <div className="notam-reference">
      <h5>{copy.reference}（{grouped.reference.length}件）</h5>
      <Notices label={copy.reference} items={grouped.reference} onShow={onShow} onRemove={onRemove} />
    </div>}
  </section>;
}

function AirportNotams({ label, airport, endpoint, planned, returnTime, flight, savedPreview, onShow, onRemove, onReport }: {
  label: string; airport: AirportOption | null; endpoint: string | null; planned?: string;
  returnTime?: string; flight?: NotamFlightWindow; savedPreview?: boolean; onReport: (items: readonly Entry[]) => void;
} & LocateHandlers) {
  const [attempt, setAttempt] = useState(0);
  const acquired = useNotamFeed(endpoint, !!endpoint, attempt);
  const items = useMemo(() => {
    if (!("snapshot" in acquired)) return noEntries;
    const times = [planned, returnTime].filter((time): time is string => !!time);
    return acquired.snapshot.notices.map(n => ({
      ...entry(n, acquired),
      outsideAirportEvents: outsideAirportTimes(n.validity, times),
    })).sort((a, b) => Number(a.outsideAirportEvents) - Number(b.outsideAirportEvents));
  }, [acquired, planned, returnTime]);
  return <NotamSection title={airport?.icao ?? copy.airport} label={label}
    acquired={acquired} items={items} flight={flight} savedPreview={savedPreview} retry={endpoint ? () => setAttempt(x => x + 1) : undefined}
    onReport={onReport} onShow={onShow} onRemove={onRemove} />;
}

export function NotamPanel({ endpoint, airports, airportPath, route, flight, departure, source, onOpenExternalUrl,
  onShow, onRemove, onReport }: {
  endpoint: string | null; airports?: { from: AirportOption | null; to: AirportOption | null };
  airportPath?: (airport: AirportOption | null) => string | null;
  route: readonly NotamCoordinate[]; flight?: NotamFlightWindow; departure?: string;
  source: "fixture" | "archive" | "airport-review" | "preview" | "live";
  onOpenExternalUrl: (url: string) => void; onReport?: (items: readonly NotamExportEntry[]) => void;
} & LocateHandlers) {
  const [attempt, setAttempt] = useState(0);
  const [fromItems, setFromItems] = useState(noEntries);
  const [toItems, setToItems] = useState(noEntries);
  const [firItems, setFirItems] = useState(noEntries);
  const state = useNotamFeed(endpoint, !!endpoint, attempt);
  const fir = useMemo(() => {
    if (!("snapshot" in state)) return noEntries;
    // Filter geography first and drop dates that are provably outside the flight in the display groups.
    const result = screenNotamSnapshot(state, route, undefined);
    return [...result.relevant.map(({ notice }) => entry(notice, state)),
      ...result.review.map(({ notice }) => entry(notice, state, true))];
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
        onShow={onShow} onRemove={onRemove} onReport={setFromItems} />
      {!sameAirport && <AirportNotams key={`to:${airports.to?.icao}`} label="目的地空港" airport={airports.to}
        endpoint={airportPath(airports.to)} planned={flight?.toUtc} flight={flight} savedPreview={source === "airport-review"}
        onShow={onShow} onRemove={onRemove} onReport={setToItems} />}
    </>}
    {endpoint && <NotamSection title={copy.route} label={copy.route} acquired={state} items={fir} flight={flight}
      retry={() => setAttempt(value => value + 1)} onShow={onShow} onRemove={onRemove} onReport={setFirItems} />}
  </section>;
}
