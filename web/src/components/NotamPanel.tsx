import type { AipAirspace } from "../aipAirspace";
import { isHighFlightLevelOnly, notamReviewCategory, distantQMarginNm, isDistantQNotice, isOutsidePublishedApproach, isUnusedAirportGca, isDistantNotamFacility } from "../notamFacility";
import { useEffect, useMemo, useState, useId } from "react";
import { ExternalLink as LinkIcon, LoaderCircle, MapPin } from "lucide-react";
import { ExternalLink } from "./ExternalLink";
import { notamPaddedPath, notamSnapshotIsStale, notamSourceUrl, screenNotamSnapshot, type FeedSnapshot, type NotamAcquisition } from "../notamFeed";
import { explainNotam, hasNotamLocation, isUnrelatedAerodromeNotice, notamBulletinKey, notamReferencePlace, notamShortEnglishHeading, notamPlace, notamDisplayValidity, notamJst, outsideAirportTimes, type NotamExportEntry, type NotamPlace } from "../notamPresentation";
import { outsideTime, type NotamCandidate, type NotamCoordinate, type NotamFlightWindow } from "../notamRoute";
import type { AirportOption } from "../types";
import { useNotamFeed } from "../useNotamFeed";
import "./NotamPanel.css";

const copy = {
  heading: "NOTAM",
  map: "の位置を地図で表示",
  referenceMap: "の参考座標を地図で表示",
  referenceAreaMap: "の参考区域を地図で表示",
  airport: "空港不明",
  route: "経路沿い",
  reference: "飛行時間との重なり未確認",
  broad: "広域等",
  training: "臨時訓練空域",
  routes: "経路・交通流制御",
  distant: `Q項円の外縁または全放球区域が経路から${distantQMarginNm} NM超`,
  complete: "NOTAMを取得しました",
  partialComplete: "NOTAMを一部取得しました",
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

export type LocatedNotam = { name: string; detailId: string; place: NotamPlace; notice: NotamCandidate; referenceOnly?: true; distant?: true };
type OnSelect = (item: LocatedNotam, open: boolean) => void;
type OnShow = (selection: LocatedNotam) => void;
type Entry = NotamExportEntry & { rowKey: string; reviewGroup?: ReturnType<typeof notamReviewCategory> | "distant"; referencePlace?: NotamPlace; outsideAirportEvents?: boolean };
type SectionReport = { exportable: readonly Entry[]; located: readonly LocatedNotam[]; coverage?: NotamFlightWindow };
const emptyReport: SectionReport = { exportable: [], located: [] };

function Coverage({ window }: { window: NotamFlightWindow }) {
  const from = notamJst(window.fromUtc).replace(/ JST$/, "");
  const to = notamJst(window.toUtc).replace(/ JST$/, "");
  return <span className="notam-meta notam-coverage" role="group" aria-label="取得範囲" title="JST">
    {from} ～ {from.slice(0, 10) === to.slice(0, 10) ? to.slice(11) : to} (I)
  </span>;
}

function locate(item: Entry, sectionId: string): LocatedNotam {
  return { name: item.notice.id, detailId: `${sectionId}-${item.rowKey}`, place: item.referencePlace ?? item.place,
    notice: item.notice, ...(item.reviewGroup === "distant" && { distant: true }), ...(item.referencePlace && { referenceOnly: true }) };
}

function hasLocation(item: Entry) {
  return hasNotamLocation(item.referencePlace ?? item.place);
}
type SnapshotResult = Extract<NotamAcquisition, { snapshot: FeedSnapshot }>;
const noEntries: readonly Entry[] = [];

// On desktop leave the page and the map where they are, even when the list is tall.
export function scrollToNotam(target: HTMLElement, block: "start" | "nearest") {
  const pane = target.closest<HTMLElement>(".planning-pane-scroll");
  if (!pane || !window.matchMedia("(min-width: 701px)").matches) {
    target.scrollIntoView({ block: "start" });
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

function entry(notice: NotamCandidate, acquisition: SnapshotResult, reviewGroup?: Entry["reviewGroup"]): Entry {
  const rowKey = encodeURIComponent(JSON.stringify([notice.id, notice.source?.header, notice.source?.a, notice.source?.d, notice.validity]));
  return { notice, place: notamPlace(notice), partial: acquisition.kind === "partial",
    retrieved: acquisition.snapshot.retrievedAtUtc, expires: acquisition.snapshot.expiresAtUtc, rowKey, reviewGroup,
    ...(reviewGroup && { referencePlace: notamReferencePlace(notice.text) }) };
}

function NotamNotice({ item, sectionId, open, onShow, onToggle }: {
  item: Entry; sectionId: string; open: boolean; onShow: OnShow; onToggle: (item: LocatedNotam, open: boolean) => void;
}) {
  const { notice } = item;
  const location = locate(item, sectionId);
  const pinLabel = notice.id + (location.referenceOnly
    ? location.place.areas.length ? copy.referenceAreaMap : copy.referenceMap
    : copy.map);
  const explanation = notamShortEnglishHeading(notice) ?? explainNotam(notice);
  const firstStatement = notice.text.trim().split(/\r?\n|[ \t]+RMK\s*:/i, 1)[0];
  const src = notice.source;
  const before = src && (["a", "b", "c", "d"] as const).flatMap(key =>
    src[key] ? [`${key.toUpperCase()}) ${src[key]}`] : []);
  const after = src && (["f", "g"] as const).flatMap(key =>
    src[key] ? [`${key.toUpperCase()}) ${src[key]}`] : []);
  const period = notamDisplayValidity(notice);
  const metadata = [!src?.d && notice.validity.schedule,
    !src?.f && !src?.g && notice.altitudeText].filter(Boolean).join(" · ");
  return <li id={location.detailId} tabIndex={-1} className="notam-row">
    <details className="notam-notice" open={open}>
      <summary className={explanation ? "notam-row-heading" : "notam-row-heading notam-row-heading--excerpt"} onClick={event => { event.preventDefault(); onToggle(location, !open); }}>
        <strong>{notice.id}</strong>
        {explanation ? <span className="notam-explanation">{explanation}</span>
          : firstStatement && <span className="notam-explanation">E) {firstStatement}</span>}
      </summary>
      {period && <pre className="notam-validity">{period}</pre>}
      {metadata && <p className="notam-meta">{metadata}</p>}
      <div className="notam-original" role="group" aria-label="原文">
        <div className="notam-item-line notam-source-head">
          <span className="notam-original-label">原文</span>
          {src && <span className="notam-received-header">{src.header}</span>}
          {src?.q && <span className="notam-received-q">Q) {src.q}</span>}
        </div>
        {!!before?.length && <div className="notam-item-line">{before.map(value => <span key={value}>{value}</span>)}</div>}
        <pre>{src ? `E) ${notice.text}` : notice.text}</pre>
        {!!after?.length && <div className="notam-item-line">{after.map(value => <span key={value}>{value}</span>)}</div>}
      </div>
    </details>
    {hasLocation(item) && <button type="button" className="notam-pin" aria-label={pinLabel}
      title={pinLabel} onClick={() => onShow(location)}>
      <MapPin aria-hidden="true" size={17} />
    </button>}
  </li>;
}

function Notices({ label, items, sectionId, opened, onShow, onToggle }: {
  label: string; items: readonly Entry[]; sectionId: string; opened: ReadonlySet<string>; onShow: OnShow;
  onToggle: (item: LocatedNotam, open: boolean) => void;
}) {
  if (!items.length) return null;
  return <ul className="notam-list" aria-label={label}>{items.map(item =>
    <NotamNotice key={item.rowKey} item={item} sectionId={sectionId}
      open={opened.has(locate(item, sectionId).detailId)} onShow={onShow} onToggle={onToggle} />)}</ul>;
}

type NotamGroups = {
  exportable: readonly Entry[]; active: readonly Entry[]; reference: readonly Entry[]; broad: readonly Entry[];
  uncovered: boolean; stale: boolean;
};

function groupNotams(items: readonly Entry[], snapshot: FeedSnapshot, flight: NotamFlightWindow | undefined,
  stale: boolean): NotamGroups {
  const uncovered = !!flight && (Date.parse(flight.fromUtc) < Date.parse(snapshot.coverage.fromUtc)
    || Date.parse(flight.toUtc) > Date.parse(snapshot.coverage.toUtc));
  const active: Entry[] = [];
  const reference: Entry[] = [];
  const broad: Entry[] = [];
  for (const item of items) {
    const { startUtc, end } = item.notice.validity;
    const reversed = !!startUtc && "utc" in end && Date.parse(end.utc) < Date.parse(startUtc);
    if (!reversed && outsideTime(item.notice.validity, flight)) continue;
    if (item.reviewGroup) broad.push(item);
    else if (reversed || uncovered || stale || snapshot.refreshing || !flight || !startUtc || end.kind === "unknown") reference.push(item);
    else active.push(item);
  }
  // Altitude is a display preference; it does not alter the export contract.
  const visible = (item: Entry) => !isHighFlightLevelOnly(item.notice);
  return { exportable: active.filter(item => !item.outsideAirportEvents),
    active: active.filter(visible), reference: reference.filter(visible), broad: broad.filter(visible), uncovered, stale };
}

function NotamSection({ title, label, acquired, items, flight, retry, savedPreview, showLocalPeriod, onShow, onSelect, onReport }: {
  title: string; label: string; acquired: ReturnType<typeof useNotamFeed>;
  items: readonly Entry[]; flight?: NotamFlightWindow; retry?: () => void; savedPreview?: boolean; showLocalPeriod?: boolean;
  onShow: OnShow; onSelect: OnSelect; onReport: (report: SectionReport) => void;
}) {
  const sectionId = useId();
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (item: LocatedNotam, open: boolean) => {
    setOpened(previous => {
      const next = new Set(previous);
      if (open) next.add(item.detailId);
      else next.delete(item.detailId);
      return next;
    });
    onSelect(item, open);
  };
  const keyed = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { rowKey } of items) counts.set(rowKey, (counts.get(rowKey) ?? 0) + 1);
    const seen = new Set<string>();
    return items.flatMap(item => {
      if (counts.get(item.rowKey) === 1) return [item];
      const rowKey = item.rowKey + "-" + encodeURIComponent(JSON.stringify(item.notice));
      if (seen.has(rowKey)) return [];
      seen.add(rowKey);
      return [{ ...item, rowKey }];
    });
  }, [items]);
  const snapshot = "snapshot" in acquired ? acquired.snapshot : undefined;
  const now = useSnapshotClock(savedPreview ? undefined : snapshot?.expiresAtUtc);
  // The isolated airport preview reproduces the saved result as of retrieval.
  const stale = !savedPreview && !!snapshot && notamSnapshotIsStale(snapshot, now);
  const grouped = useMemo(() => snapshot ? groupNotams(keyed, snapshot, flight, stale) : null,
    [keyed, snapshot, flight, stale]);
  const active = grouped?.active ?? noEntries;
  const report = useMemo<SectionReport>(() => grouped ? {
    exportable: grouped.exportable,
    located: [...grouped.active, ...grouped.reference, ...grouped.broad].filter(hasLocation).map(item => locate(item, sectionId)),
    coverage: snapshot?.coverage,
  } : emptyReport, [grouped, sectionId, snapshot]);
  useEffect(() => { onReport(report); }, [onReport, report]);
  const hasEntries = !!(active.length || grouped?.reference.length || grouped?.broad.length);
  const noMatches = !hasEntries && !grouped?.uncovered && !stale
    && !!flight && acquired.kind === "complete" && !snapshot?.refreshing && !snapshot?.refreshFailure;
  const status = !snapshot ? (acquired.kind === "loading" ? copy.loading : acquired.kind === "idle" ? null : copy.failed)
    : snapshot.refreshing ? copy.loading
    : snapshot.refreshFailure ? copy.failed
    : noMatches ? copy.zero
    : (!flight || grouped?.uncovered || stale || (acquired.kind === "partial" && !hasEntries))
      ? (grouped?.reference.length || grouped?.broad.length ? null : copy.unconfirmed)
      : acquired.kind === "partial" ? copy.partial : null;
  const canRetry = retry && (!snapshot ? acquired.kind !== "loading" : stale && !snapshot.refreshing);
  const coverage = showLocalPeriod && snapshot && <Coverage window={snapshot.coverage} />;
  const controls = <>
    {status && <span className="notam-status" role="status">{status}</span>}
    {canRetry && <button type="button" className="notam-retry" onClick={retry}>{copy.retry}</button>}
  </>;
  const lists = <>
    <Notices label={copy.heading} items={flight ? active : grouped?.reference ?? noEntries}
      sectionId={sectionId} opened={opened} onShow={onShow} onToggle={toggle} />
    {flight && !!grouped?.reference.length && <div className="notam-reference">
      <h5>{copy.reference}（{grouped.reference.length}件）</h5>
      <Notices label={copy.reference} items={grouped.reference} sectionId={sectionId} opened={opened} onShow={onShow} onToggle={toggle} />
    </div>}
  </>;
  const reviewLists = (["broad", "training", "routes", "distant"] as const).map(group => {
    const rows = grouped?.broad.filter(item => item.reviewGroup === group);
    if (!rows?.length) return null;
    return <details key={group} className={`notam-disclosure notam-${group}`} open={group === "broad"}>
      <summary><h4>{copy[group]}（{rows.length}件）</h4></summary>
      <Notices label={copy[group]} items={rows} sectionId={sectionId} opened={opened} onShow={onShow} onToggle={toggle} />
    </details>;
  });
  return <section className="notam-group" aria-label={label}>
    <details className="notam-disclosure" open>
      <summary><h4>{title}</h4>{coverage}</summary>
      <div className="notam-group-content">
        {(status || canRetry) && <div className="notam-group-header">{controls}</div>}
        {lists}
      </div>
    </details>
    {reviewLists}
  </section>;
}

function useSectionFeed(endpoint: string | null, flight?: NotamFlightWindow) {
  const [attempt, setAttempt] = useState(0);
  const path = notamPaddedPath(endpoint, flight);
  const state = useNotamFeed(path, !!path, attempt);
  const acquired = endpoint && !path ? { kind: "failed" } as const : state;
  return { acquired, retry: path ? () => setAttempt(x => x + 1) : undefined };
}

function AirportNotams({ label, airport, acquired, retry, planned, returnTime, flight, savedPreview, showLocalPeriod, onShow, onSelect, onReport }: {
  label: string; airport: AirportOption | null; planned?: string;
  returnTime?: string; flight?: NotamFlightWindow; savedPreview?: boolean; showLocalPeriod?: boolean;
  onShow: OnShow; onSelect: OnSelect; onReport: (report: SectionReport) => void;
} & ReturnType<typeof useSectionFeed>) {
  const items = useMemo(() => {
    if (!("snapshot" in acquired)) return noEntries;
    const times = [planned, returnTime].filter((time): time is string => !!time);
    return acquired.snapshot.notices.map(n => ({
      ...entry(n, acquired),
      outsideAirportEvents: outsideAirportTimes(n.validity, times),
    })).sort((a, b) => Number(a.outsideAirportEvents) - Number(b.outsideAirportEvents));
  }, [acquired, planned, returnTime]);
  return <NotamSection title={airport?.icao ?? copy.airport} label={label}
    acquired={acquired} items={items} flight={flight} showLocalPeriod={showLocalPeriod} savedPreview={savedPreview} retry={retry}
    onReport={onReport} onShow={onShow} onSelect={onSelect} />;
}

export function NotamPanel({ endpoint, airports, airportPath, route, flight, departure, source, onOpenExternalUrl,
  onShow, onSelect, onMapReport, onReport, aip, vorUse }: {
  aip?: AipAirspace | null;
  vorUse?: readonly string[];
  endpoint: string | null; airports?: { from: AirportOption | null; to: AirportOption | null };
  airportPath?: (airport: AirportOption | null) => string | null;
  route: readonly NotamCoordinate[]; flight?: NotamFlightWindow; departure?: string;
  source: "fixture" | "archive" | "airport-review" | "preview" | "live";
  onOpenExternalUrl: (url: string) => void; onReport?: (items: readonly NotamExportEntry[]) => void;
  onShow: OnShow; onSelect: OnSelect; onMapReport: (items: readonly LocatedNotam[]) => void;
}) {
  const [fromItems, setFromItems] = useState(emptyReport);
  const [toItems, setToItems] = useState(emptyReport);
  const [firItems, setFirItems] = useState(emptyReport);
  const fetchWindow = source === "live" || source === "preview" ? flight : undefined;
  const fromIcao = airports?.from?.icao;
  const toIcao = airports?.to?.icao;
  const sameAirport = !!(airports?.from && airports.to && airports.from.icao === airports.to.icao);
  const fromFeed = useSectionFeed(airportPath?.(airports?.from ?? null) ?? null, fetchWindow);
  const toFeed = useSectionFeed(sameAirport ? null : airportPath?.(airports?.to ?? null) ?? null, fetchWindow);
  const firFeed = useSectionFeed(endpoint, fetchWindow);
  const state = firFeed.acquired;
  const feeds = [fromFeed.acquired, toFeed.acquired, state].filter(feed => feed.kind !== "idle");
  const loading = feeds.some(feed => feed.kind === "loading" || ("snapshot" in feed && feed.snapshot.refreshing));
  const settled = feeds.length > 0 && feeds.every(feed => "snapshot" in feed
    && !feed.snapshot.refreshing && !feed.snapshot.refreshFailure);
  const completion = settled ? (feeds.some(feed => feed.kind === "partial") ? copy.partialComplete : copy.complete) : "";
  const fir = useMemo(() => {
    if (!("snapshot" in state)) return noEntries;
    const result = screenNotamSnapshot(state, route, flight);
    const visibleAirportNotices = [fromFeed.acquired, toFeed.acquired].flatMap(feed =>
      "snapshot" in feed ? feed.snapshot.notices.filter(notice => !outsideTime(notice.validity, flight)) : []);
    const airportBulletins = new Set(visibleAirportNotices.map(notamBulletinKey));
    const mapCopyKey = (n: NotamCandidate) => JSON.stringify([notamBulletinKey(n), n.location]);
    // During a flight, a visible airport copy may be stale or outside the
    // departure/arrival time. It must not suppress an exportable FIR notice.
    const mapCopies = flight
      ? [...fromItems.exportable, ...toItems.exportable].map(item => item.notice)
      : visibleAirportNotices;
    const airportMapCopies = new Set(mapCopies.map(mapCopyKey));
    return [...result.relevant.filter(({ notice }) => !airportMapCopies.has(mapCopyKey(notice)))
        .map(({ notice }) => entry(notice, state)),
      ...result.review.filter(({ notice }) => !isUnrelatedAerodromeNotice(notice, [fromIcao, toIcao])
        && !isOutsidePublishedApproach(notice, route, [fromIcao, toIcao], aip)
        && !isUnusedAirportGca(notice, [fromIcao, toIcao])
        && !isDistantNotamFacility(notice, route, [fromIcao, toIcao], aip, vorUse))
        .map(({ notice }) => entry(notice, state,
          isDistantQNotice(notice, route, [fromIcao, toIcao], aip, vorUse) ? "distant" : notamReviewCategory(notice, route, [fromIcao, toIcao], aip)))
        // Airport rows do not offer the FIR reference-area overlay.
        .filter(item => !airportBulletins.has(notamBulletinKey(item.notice)) || item.referencePlace?.areas.length)];
  }, [state, route, flight, fromFeed.acquired, toFeed.acquired, fromItems, toItems, fromIcao, toIcao, aip, vorUse]);
  const reports = useMemo(() => [fromItems, ...(sameAirport ? [] : [toItems]), firItems],
    [fromItems, toItems, sameAirport, firItems]);
  const expected = [airportPath?.(airports?.from ?? null) ? fromItems : null,
    !sameAirport && airportPath?.(airports?.to ?? null) ? toItems : null, endpoint ? firItems : null]
    .filter(report => report !== null);
  const first = expected[0]?.coverage;
  const period = first && expected.every(({ coverage }) =>
    coverage?.fromUtc === first.fromUtc && coverage.toUtc === first.toUtc) ? first : undefined;
  const archive = source === "archive" || source === "airport-review";
  const mapItems = useMemo(() => reports.flatMap(report => report.located), [reports]);
  useEffect(() => { onMapReport(mapItems); }, [mapItems, onMapReport]);
  useEffect(() => () => onMapReport([]), [onMapReport]);
  const exportItems = useMemo(() => {
    const seen = new Set<string>();
    return reports.flatMap(report => report.exportable).filter(item => {
      if (!hasNotamLocation(item.place)) return false;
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
      {loading && <LoaderCircle className="notam-spinner" size={15} aria-label={copy.loading} role="img" />}
      <span role="status" className="notam-completion">{completion}</span>
      {period && <Coverage window={period} />}
      {source !== "live" && !archive && <span className="notam-meta">{copy.demo}</span>}
      <ExternalLink href={notamSourceUrl} onOpen={onOpenExternalUrl}>{copy.source}<LinkIcon size={13} aria-hidden="true" /></ExternalLink>
    </header>
    {archive && <p className="notam-trial notam-meta" role="note" aria-label="試用情報">{copy.archive}</p>}
    {airports && airportPath && <>
      <AirportNotams key={`from:${airports.from?.icao}`} label={sameAirport ? "出発・目的地空港" : "出発空港"}
        airport={airports.from} {...fromFeed} planned={departure}
        returnTime={sameAirport ? flight?.toUtc : undefined} flight={flight} showLocalPeriod={!period} savedPreview={source === "airport-review"}
        onShow={onShow} onSelect={onSelect} onReport={setFromItems} />
      {!sameAirport && <AirportNotams key={`to:${airports.to?.icao}`} label="目的地空港" airport={airports.to}
        {...toFeed} planned={flight?.toUtc} flight={flight} showLocalPeriod={!period} savedPreview={source === "airport-review"}
        onShow={onShow} onSelect={onSelect} onReport={setToItems} />}
    </>}
    {endpoint && <NotamSection title={copy.route} label={copy.route} {...firFeed} items={fir} flight={flight} showLocalPeriod={!period}
      onShow={onShow} onSelect={onSelect} onReport={setFirItems} />}
  </section>;
}
