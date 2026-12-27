import { buildWbInput, readWbEdits, type WbInput, type WbMasters, type WbValue } from "./weightBalanceInput";
import type { WebState } from "./types";
import { sameProjectContent } from "./projectLoad";

function condition<T>({ value, source }: WbValue<T>) {
  return { value, source };
}

function airport({ icao, runway, oatC, windFromDeg, windKt, qnhInHg }: WbInput["departure"]) {
  if (typeof icao !== "string" || !/^[A-Z]{4}$/.test(icao)
    || (windFromDeg.value !== null && !(windFromDeg.value >= 0 && windFromDeg.value <= 360))
    || (windKt.value !== null && !(windKt.value >= 0))) return null;
  return {
    icao, runway: condition(runway), oatC: condition(oatC),
    windFromDeg: condition(windFromDeg), windKt: condition(windKt), qnhInHg: condition(qnhInHg),
  };
}

export function prepareWbHandoff(state: WebState, masters: WbMasters | null, reviewed: WbInput | null) {
  const { project } = state;
  if (!project || !reviewed) return null;
  const edits = readWbEdits(project);
  if (!edits) return null;
  const { confirmed } = buildWbInput({ ...state, project }, state.readiness.calculationIsCurrent, reviewed.fob.gal, masters, edits);
  if (!confirmed || !sameProjectContent(confirmed, reviewed)) return null;

  const { flight, flightDate, etdJst, fob } = confirmed;
  const departure = airport(confirmed.departure);
  const arrival = airport(confirmed.arrival);
  if (!departure || !arrival || flight.navBofGal < 0
    || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\+09:00$/.test(etdJst)
    || !/^\d{1,6}(\.\d{1,6})?$/.test(String(fob.gal))) return null;

  return {
    bofUsGal: { navLog: flight.navBofGal, internal: flight.bof.gal },
    conditions: {
      format: "navmate.sr22-flight", version: 1,
      flightDate, etdJst, etaUtc: flight.etaUtc, eteSeconds: flight.eteSeconds,
      fobUsGal: fob.gal, taxiRunupUsGal: flight.ground.gal,
      departure, arrival,
    },
  };
}
