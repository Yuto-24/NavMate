import type { VorColumn } from "./applicationSession";
import type { AirportOption, NavLogDisplayRow, Project } from "./types";
import { DEFAULT_VOR_STATION, nearestVorStation, orderVorStationsForRoute, VOR_STATIONS, type VorStation } from "./vorRadial";

export function airportVorStations(
  airports: Pick<AirportOption, "id" | "vorIdentifier">[], departure: string, destination: string,
): VorStation[] {
  const identifiers = [departure, destination].map(id => airports.find(airport => airport.id === id)?.vorIdentifier);
  return [...new Set(identifiers)].flatMap(identifier => VOR_STATIONS.filter(station => station.identifier === identifier));
}

export function resolveVorStations(columns: VorColumn[], candidates: VorStation[], selectionKey: string) {
  const assigned = new Set<string>();
  const reserve = (identifier: string | undefined) => {
    const station = candidates.find(candidate => candidate.identifier === identifier);
    if (!station || assigned.has(station.identifier)) return null;
    assigned.add(station.identifier);
    return station;
  };
  // Explicit choices take precedence; reserve every retained automatic choice before filling gaps.
  const selected = columns.map(column => column.stationIdentifier ? reserve(column.stationIdentifier) : null);
  columns.forEach((column, index) => {
    if (column.stationIdentifier === null && column.automaticSelectionKey === selectionKey) {
      selected[index] = reserve(column.automaticStationIdentifier);
    }
  });
  return columns.map((column, index) => {
    if (selected[index] || column.stationIdentifier !== null) return selected[index] ?? null;
    const station = candidates.find(candidate => !assigned.has(candidate.identifier)) ?? null;
    if (station) assigned.add(station.identifier);
    return station;
  });
}

export function retainVorStations(columns: VorColumn[], candidates: VorStation[], selectionKey: string): VorColumn[] {
  const selected = resolveVorStations(columns, candidates, selectionKey);
  return columns.map((column, index) => ({
    ...column,
    automaticStationIdentifier: column.stationIdentifier === null ? selected[index]?.identifier : undefined,
    automaticSelectionKey: column.stationIdentifier === null ? selectionKey : undefined,
  }));
}

export function selectVorStation(
  columns: VorColumn[], columnId: number, identifier: string | null, candidates: VorStation[], selectionKey: string,
): VorColumn[] {
  // A stale event cannot take a station explicitly selected in another column.
  if (identifier && columns.some(column => column.id !== columnId && column.stationIdentifier === identifier)) {
    return columns;
  }
  const retained = retainVorStations(columns, candidates, selectionKey);
  return retainVorStations(retained.map(column => column.id === columnId
    ? { ...column, stationIdentifier: identifier,
        automaticStationIdentifier: column.stationIdentifier === null && identifier === null
          ? column.automaticStationIdentifier : undefined }
    : column), candidates, selectionKey);
}

// Resolve once for both the NAV LOG columns and NOTAM screening.
export function navLogVorSelection(
  project: Pick<Project, "departure_airport_id" | "destination_airport_id"> & {
    route_nodes: Pick<Project["route_nodes"][number], "sequence" | "latitude_deg" | "longitude_deg">[];
  },
  airports: AirportOption[], rows: Pick<NavLogDisplayRow, "from_latitude_deg" | "from_longitude_deg">[], columns: VorColumn[],
) {
  const first = rows.find(row => row.from_latitude_deg != null && row.from_longitude_deg != null);
  const automatic = first?.from_latitude_deg != null && first.from_longitude_deg != null
    ? nearestVorStation(first.from_latitude_deg, first.from_longitude_deg) : DEFAULT_VOR_STATION;
  const fixedStations = airportVorStations(airports, project.departure_airport_id, project.destination_airport_id);
  const route = [...project.route_nodes].sort((left, right) => left.sequence - right.sequence);
  const orderedVorStations = orderVorStationsForRoute(route).filter(station => !fixedStations.includes(station));
  const automaticCandidates = orderedVorStations.includes(automatic) ? [automatic, ...orderedVorStations] : orderedVorStations;
  const vorSelectionKey = JSON.stringify([automatic.identifier, route.map(node => [node.latitude_deg, node.longitude_deg])]);
  const optional = resolveVorStations(columns, automaticCandidates, vorSelectionKey);
  return { fixedStations, orderedVorStations, automaticCandidates, vorSelectionKey,
    selectedVorStations: [...optional, ...fixedStations] };
}
