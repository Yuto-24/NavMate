import { roundHalfUp } from "./displayRounding";
import type { PublicShare } from "./projectShare";
import type {
  AdoptedValue,
  CalculationOutcome,
  FlightPhase,
} from "./types";

const CLIMB_PHASES = new Set<FlightPhase>(["CLIMB"]);
const CRUISE_PHASES = new Set<FlightPhase>(["CRUISE"]);
const DESCENT_PHASES = new Set<FlightPhase>(["DESCENT", "VISUAL_ARRIVAL"]);
const TGL_MINUTES_PER_CIRCUIT = 7;
const TGL_GAL_PER_CIRCUIT = 2;
const ADDITIONAL_MINUTES = 10;
const RESERVE_MINUTES = 45;
const EXTRA_ENDURANCE_GPH = 16.5;

export interface FuelPlanDisplay {
  taxiRunupMinutes: number;
  taxiRunupGal: number;
  climbMinutes: number | null;
  climbGal: number | null;
  cruiseMinutes: number | null;
  cruiseGal: number | null;
  descentMinutes: number | null;
  descentGal: number | null;
  tglMinutes: number;
  tglGal: number;
  additionalMinutes: number;
  additionalGal: number;
  reserveMinutes: number;
  reserveGal: number;
  bofGal: number | null;
  minRequiredMinutes: number | null;
  minRequiredGal: number | null;
  extraMinutes: number | null;
  extraGal: number | null;
  totalMinutes: number | null;
  totalGal: number;
}

function adopted<T>(value: AdoptedValue<T>): T | null {
  return value.adopted_source === "MANUAL"
    ? value.manual_override
    : value.automatic_value;
}

function fuelTenths(value: number): number {
  return Math.round(roundHalfUp(value, 0.1) * 10);
}

function gallons(tenths: number | null): number | null {
  return tenths === null ? null : tenths / 10;
}

function phaseFuelTenths(
  outcome: CalculationOutcome,
  phases: Set<FlightPhase>,
): number | null {
  if (outcome.sections.length === 0) return null;
  const amounts = outcome.sections
    .filter((section) => phases.has(section.phase))
    .map((section) => adopted(section.section_fuel_gal));
  if (amounts.some((amount) => amount === null)) return null;
  return amounts.reduce<number>(
    (sum, amount) => sum + fuelTenths(amount ?? 0),
    0,
  );
}

function phaseMinutes(
  outcome: CalculationOutcome,
  phases: Set<FlightPhase>,
): number | null {
  if (outcome.sections.length === 0) return null;
  const seconds = outcome.sections
    .filter((section) => phases.has(section.phase))
    .map((section) => adopted(section.zone_ete_seconds));
  if (seconds.some((value) => value === null)) return null;
  const totalSeconds = seconds.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  return roundHalfUp(totalSeconds / 60, 1);
}

function sumKnown(values: Array<number | null>): number | null {
  return values.some((value) => value === null)
    ? null
    : values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
}

type PhaseDisplay = { fuelTenths: number | null; minutes: number | null };

export function snapshotFuelFields({
  fuel_plan, display_rows, descent_minutes,
}: Pick<PublicShare["calculation"], "fuel_plan" | "display_rows" | "descent_minutes">) {
  const zones = display_rows.filter(row => row.row_type === "CALCULATION_ZONE");
  function phase(name: "CLIMB" | "CRUISE", exact: number | null): PhaseDisplay {
    const rows = zones.filter(row => row.phase === name);
    const amounts = rows.map(({ fuel }) => typeof fuel.effective_value === "number" ? fuel.effective_value : null);
    const total = sumKnown(amounts);
    if (exact === null || total === null || Math.abs(total - exact) > Number.EPSILON * rows.length * Math.abs(exact)) {
      return { fuelTenths: null, minutes: null };
    }
    const seconds = sumKnown(rows.map(({ ete }) => typeof ete.effective_value === "number" ? ete.effective_value : null));
    return {
      fuelTenths: sumKnown(amounts.map(value => value === null ? null : fuelTenths(value))),
      minutes: seconds === null ? null : roundHalfUp(seconds / 60, 1),
    };
  }
  const climb = phase("CLIMB", fuel_plan.climb_gal);
  const cruise = phase("CRUISE", fuel_plan.cruise_gal);
  // SECT includes the rounded visual-arrival zones omitted from the public child rows.
  const legs = display_rows.filter(row => row.row_type === "PHYSICAL_LEG_SUMMARY");
  const route = legs.length ? sumKnown(legs.map(({ fuel }) => {
    const amount = /^(\d+\.\d) \/ -?\d+\.\d$/.exec(fuel.text ?? "");
    return amount ? fuelTenths(Number(amount[1])) : null;
  })) : null;
  const descent = route === null || climb.fuelTenths === null || cruise.fuelTenths === null
    ? null : route - climb.fuelTenths - cruise.fuelTenths;
  return fuelPlanDisplay(fuel_plan, climb, cruise, {
    fuelTenths: fuel_plan.descent_gal !== null && descent !== null && descent >= 0 ? descent : null,
    minutes: descent_minutes ?? null,
  });
}

/** Build every Fuel Plan cell from the operands visible to the user. */
export function buildFuelPlanDisplay(outcome: CalculationOutcome): FuelPlanDisplay {
  const phase = (phases: Set<FlightPhase>) => ({
    fuelTenths: phaseFuelTenths(outcome, phases),
    minutes: phaseMinutes(outcome, phases),
  });
  return fuelPlanDisplay(outcome.fuel_plan, phase(CLIMB_PHASES), phase(CRUISE_PHASES), phase(DESCENT_PHASES));
}

function fuelPlanDisplay(
  exact: CalculationOutcome["fuel_plan"], climb: PhaseDisplay, cruise: PhaseDisplay, descent: PhaseDisplay,
): FuelPlanDisplay {
  const taxiFuel = fuelTenths(exact.taxi_runup_gal);
  const tglFuel = fuelTenths(exact.tgl_gal);
  const additionalFuel = fuelTenths(exact.additional_gal);
  const reserveFuel = fuelTenths(exact.reserve_gal);
  const totalFuel = fuelTenths(exact.total_usable_gal);
  const bofFuel = sumKnown([
    climb.fuelTenths,
    cruise.fuelTenths,
    descent.fuelTenths,
    tglFuel,
    additionalFuel,
  ]);
  const minRequiredFuel = bofFuel === null
    ? null
    : taxiFuel + bofFuel + reserveFuel;
  const extraFuel = minRequiredFuel === null ? null : totalFuel - minRequiredFuel;

  const tglTime = exact.tgl_gal / TGL_GAL_PER_CIRCUIT * TGL_MINUTES_PER_CIRCUIT;
  const minRequiredTime = sumKnown([
    exact.taxi_runup_minutes,
    climb.minutes,
    cruise.minutes,
    descent.minutes,
    tglTime,
    ADDITIONAL_MINUTES,
    RESERVE_MINUTES,
  ]);
  const extraTime = extraFuel === null
    ? null
    : roundHalfUp((extraFuel / 10) / EXTRA_ENDURANCE_GPH * 60, 1);
  const totalTime = minRequiredTime === null || extraTime === null
    ? null
    : minRequiredTime + extraTime;

  return {
    taxiRunupMinutes: exact.taxi_runup_minutes,
    taxiRunupGal: taxiFuel / 10,
    tglMinutes: tglTime,
    tglGal: tglFuel / 10,
    additionalMinutes: ADDITIONAL_MINUTES,
    additionalGal: additionalFuel / 10,
    reserveMinutes: RESERVE_MINUTES,
    reserveGal: reserveFuel / 10,
    totalGal: totalFuel / 10,
    climbMinutes: climb.minutes,
    climbGal: gallons(climb.fuelTenths),
    cruiseMinutes: cruise.minutes,
    cruiseGal: gallons(cruise.fuelTenths),
    descentMinutes: descent.minutes,
    descentGal: gallons(descent.fuelTenths),
    bofGal: gallons(bofFuel),
    minRequiredMinutes: minRequiredTime,
    minRequiredGal: gallons(minRequiredFuel),
    extraMinutes: extraTime,
    extraGal: gallons(extraFuel),
    totalMinutes: totalTime,
  };
}
