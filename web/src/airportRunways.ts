import catalog from "../../data/reference/airport-runways-20261224.json" with { type: "json" };

const airports: Readonly<Record<string, { readonly runways: readonly string[] }>> = catalog.airports;

// The runway candidates come from the same set of ICAO codes as the airport master,
// independently of available weather. Unknown codes still allow manual entry.
export function airportRunwayDesignators(airport?: string | null): readonly string[] {
  return airport && Object.hasOwn(airports, airport) ? airports[airport]!.runways : [];
}
