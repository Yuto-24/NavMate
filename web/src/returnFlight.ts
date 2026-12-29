import { buildFuelPlanDisplay } from "./fuelPlanDisplay";
import { usableFuelGal, validFlightDate } from "./forms";
import type { WebState } from "./types";

export function returnFlightInputs({ project, outcome, airports, readiness }: WebState) {
  if (!project || !outcome || !readiness.calculationIsCurrent || outcome.project_id !== project.id ||
      !["READY_FOR_COPY", "CALCULATION_WARNING"].includes(outcome.status)) return null;

  const airport = airports.find(item => item.id === project.destination_airport_id);
  const ete = outcome.sections.at(-1)?.cumulative_ete_seconds;
  if (!airport || !ete) return null;
  const seconds = ete.adopted_source === "AUTOMATIC" ? ete.automatic_value :
    ete.adopted_source === "MANUAL" ? ete.manual_override : ete.manual_override ?? ete.automatic_value;
  const departure = project.planned_departure_time_jst;
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0 ||
      !validFlightDate(project.flight_date) || !departure.startsWith(project.flight_date + "T") ||
      !departure.endsWith("+09:00")) return null;

  const etaSeconds = Date.parse(departure) / 1000 + seconds;
  const etdSeconds = (Math.ceil(etaSeconds / 300) + 1) * 300;
  const etd = new Date((etdSeconds + 9 * 3600) * 1000);
  if (!Number.isFinite(etd.getTime())) return null;
  const iso = etd.toISOString();
  if (!validFlightDate(iso.slice(0, 10))) return null;

  const fuel = outcome.fuel_plan;
  if (fuel.total_usable_gal !== project.total_usable_fuel_gal || fuel.bof_gal === null ||
      ![fuel.total_usable_gal, fuel.bof_gal, fuel.taxi_runup_gal].every(n => Number.isFinite(n) && n >= 0)) return null;
  const { totalGal, bofGal, taxiRunupGal } = buildFuelPlanDisplay(outcome);
  if (bofGal === null) return null;
  const totalUsableFuelGal = String(Math.round((totalGal - bofGal - taxiRunupGal) * 10) / 10);
  if (usableFuelGal({ totalUsableFuelGal }) === null) return null;
  return { airport, flightDate: iso.slice(0, 10), departureTimeJst: iso.slice(11, 16),
    totalUsableFuelGal, runUpIncluded: false,
    airConditioningEnabled: project.air_conditioning_enabled,
    noseFairingEnabled: project.nose_fairing_enabled,
    eocOneMinute: project.eoc_one_minute ?? true };
}
