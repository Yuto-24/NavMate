import { routeEndpoint } from "./helpers/routeEndpoint";
import { expectMobileMapBeforePane, expectPlanningLayout } from "./helpers/planningLayout";
import { zoomMapTo } from "./helpers/mapCandidates";
import { clickMapCoordinate } from "./helpers/mapCoordinate";
import { openProjectMenu } from "./helpers/header";
import { confirmImportedDraft, expectImportedDraft, enterImportWorkflow } from "./helpers/importWorkflow";
import { observeLegacySession } from "./helpers/legacySession";
import { disableClipboardRead } from "./helpers/clipboard";
import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { rjfmMapReferenceFixture, gsiAirspaceTile103Fixture, gsiAirspaceTile104Fixture, type GsiFixtureMode, gsiPayloadForMode } from "./helpers/gsiAirspace";

import type { UpdateProjectInput } from "../src/application";
import type {
  NavLogDisplayRow,
  RjfmDepartureGuidance,
  WebState,
} from "../src/types";

const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document><Placemark><name>RJFM-RJFO</name><LineString><coordinates>
    131.4486111111,31.8772222222,0
    131.5000000000,32.4000000000,0
    131.6500000000,33.1000000000,0
    131.7000000000,33.4000000000,0
    131.7372222222,33.4794444444,0
  </coordinates></LineString></Placemark></Document>
</kml>`;


const issue129OmaruPointKml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Folder><name>RJFM to RJFO</name>
<Placemark><name>RJFM→UMK</name><LineString><coordinates>131.449,31.877 131.42429852046251,31.985137767624444</coordinates></LineString></Placemark>
<Placemark><name>UMK→小丸</name><LineString><coordinates>131.42429852046251,31.985137767624444 131.47036916946163,32.16255070087476</coordinates></LineString></Placemark>
<Placemark><name>小丸→RJFO</name><LineString><coordinates>131.47036916946163,32.16255070087476 131.737,33.479</coordinates></LineString></Placemark>
<Placemark><name>小丸</name><Point><coordinates>131.47036916946163,32.16255070087476</coordinates></Point></Placemark>
</Folder></Document></kml>`;

const kmlFromRjfk = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document><Placemark><name>RJFK-RJFO</name><LineString><coordinates>
    130.7194444444,31.8033333333,0
    131.0000000000,32.4000000000,0
    131.4000000000,33.1000000000,0
    131.7372222222,33.4794444444,0
  </coordinates></LineString></Placemark></Document>
</kml>`;

const rjfmPhysicalUmkOmaruKml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
  <Placemark><name>小丸～日振島～祝島～ゴルフコース</name>
  <LineString><coordinates>
    131.4488055215004,31.87716585260077,0
    131.4317398539069,31.98214589070221,0
    131.4734489929498,32.16275095638636,0
    132.2948734240414,33.1802236311398,0
    131.9894319344609,33.78695544494976,0
    131.67890296839,33.62999835453385,0
    131.7371811724867,33.47957070171427,0
  </coordinates></LineString></Placemark>
</Document></kml>`;

const rjfmDepartureGuidanceFixture: RjfmDepartureGuidance = {
  rule_version: "RJFM_NORTHBOUND_R6_5_1_V2",
  reference_revision: "2026-08-17-rjfm-umk-guidance-v2",
  reference_content_fingerprint: "b".repeat(64),
  source_effective_dates: {
    training_procedure: "2024-05-01",
    aip_rjfm: "2026-03-01",
    pca_notice: "2020-11-05",
  },
  generated_against_fingerprint: "a".repeat(64),
  center_route: [
    {
      latitude_deg: 31.9851378,
      longitude_deg: 131.4242985,
      source: "KML:UMK",
      estimated_error_nm: 0,
    },
    {
      latitude_deg: 32.0852164,
      longitude_deg: 131.4500908,
      source: "RJFM_REFERENCE:OVER_FIELD",
      estimated_error_nm: 0.35,
    },
    {
      latitude_deg: 32.1625507,
      longitude_deg: 131.4703692,
      source: "KML:OMARU",
      estimated_error_nm: 0,
    },
  ],
  candidates: [
    {
      runway: "09",
      status: "VALID",
      turn_method: "FIXED_BANK_20",
      turn_direction: "LEFT",
      path: [
        {
          latitude_deg: 31.87618,
          longitude_deg: 131.43528,
          altitude_ft_msl: 15,
          elapsed_seconds: 0,
          segment: "INITIAL",
        },
        {
          latitude_deg: 31.91,
          longitude_deg: 131.39,
          altitude_ft_msl: 2400,
          elapsed_seconds: 150,
          segment: "EXTENSION_TURN",
        },
        {
          latitude_deg: 31.9851378,
          longitude_deg: 131.4242985,
          altitude_ft_msl: 5500,
          elapsed_seconds: 360,
          segment: "CENTER_INTERCEPT",
        },
      ],
      constraints: [
        {
          code: "UMK_TARGET",
          passed: true,
          hard: true,
          message: "UMK位置・高度の許容差内です。",
          metadata: {},
        },
      ],
      full_turns: 1,
      partial_turn_deg: 92.4,
      turn_entry_radial_deg: 326.2,
      turn_entry_dme_nm: 3.8,
      turn_entry_altitude_ft_msl: 2380,
      exit_drift_nm: 0.31,
      expected_time_delta_seconds: 47,
      position_residual_nm: 0.004,
      altitude_residual_ft: 4,
      tangent_residual_deg: 0.1,
      notes: ["風を含む地上軌跡です。"],
    },
    {
      runway: "27",
      status: "HARD_INVALID",
      turn_method: "ADJUSTED_MAX_RADIUS",
      turn_direction: "RIGHT",
      path: [
        {
          latitude_deg: 31.87807,
          longitude_deg: 131.46161,
          altitude_ft_msl: 21,
          elapsed_seconds: 0,
          segment: "INITIAL",
        },
        {
          latitude_deg: 31.93,
          longitude_deg: 131.5,
          altitude_ft_msl: 2700,
          elapsed_seconds: 185,
          segment: "EXTENSION_TURN",
        },
        {
          latitude_deg: 31.9851378,
          longitude_deg: 131.4242985,
          altitude_ft_msl: 5500,
          elapsed_seconds: 340,
          segment: "CENTER_INTERCEPT",
        },
      ],
      constraints: [
        {
          code: "PCA_PENETRATION",
          passed: false,
          hard: true,
          message: "PCA運用高度帯への進入を検出しました。",
          metadata: {},
        },
      ],
      full_turns: 0,
      partial_turn_deg: 188.1,
      turn_entry_radial_deg: 41.6,
      turn_entry_dme_nm: 5.2,
      turn_entry_altitude_ft_msl: 2850,
      exit_drift_nm: 0.52,
      expected_time_delta_seconds: -20,
      position_residual_nm: 0.008,
      altitude_residual_ft: 7,
      tangent_residual_deg: 0.1,
      notes: ["不成立経路は編集画面の診断専用です。"],
    },
  ],
  limitations: [
    "経路候補は計画支援用であり、ATC指示と実機の飛行を優先してください。",
  ],
};

const rjfmValidUnavailableGuidanceFixture: RjfmDepartureGuidance = {
  ...rjfmDepartureGuidanceFixture,
  candidates: [
    {
      ...rjfmDepartureGuidanceFixture.candidates[0]!,
      status: "VALID",
      constraints: [
        {
          code: "UMK_TARGET",
          passed: true,
          hard: true,
          message: "UMK位置・高度の許容差内です。",
          metadata: {},
        },
      ],
      turn_entry_dme_nm: 4.8,
      notes: [],
    },
    {
      runway: "27",
      status: "UNAVAILABLE",
      turn_method: "NONE",
      turn_direction: "RIGHT",
      path: [],
      constraints: [],
      full_turns: 0,
      partial_turn_deg: null,
      turn_entry_radial_deg: null,
      turn_entry_dme_nm: null,
      turn_entry_altitude_ft_msl: null,
      exit_drift_nm: null,
      expected_time_delta_seconds: null,
      position_residual_nm: null,
      altitude_residual_ft: null,
      tangent_residual_deg: null,
      notes: ["採用済みの風データがないため算出できません。"],
    },
  ],
};

interface GsiFixtureState {
  mode: GsiFixtureMode;
  pendingPeerAborted: boolean;
}

const gsiFixtureStateByPage = new WeakMap<Page, GsiFixtureState>();

function setGsiFixtureMode(page: Page, mode: GsiFixtureMode): void {
  const state = gsiFixtureStateByPage.get(page);
  if (state === undefined) {
    gsiFixtureStateByPage.set(page, { mode, pendingPeerAborted: false });
    return;
  }
  state.mode = mode;
  state.pendingPeerAborted = false;
}

function didGsiPendingPeerAbort(page: Page): boolean {
  return gsiFixtureStateByPage.get(page)?.pendingPeerAborted ?? false;
}

async function installGsiAirspaceRoute(page: Page): Promise<void> {
  setGsiFixtureMode(page, "valid");
  page.on("requestfailed", (request) => {
    const state = gsiFixtureStateByPage.get(page);
    if (
      state?.mode === "http-error-with-peer-pending"
      && request.url().endsWith("/104.geojson")
    ) {
      state.pendingPeerAborted = true;
    }
  });
  await page.route(
    "https://maps.gsi.go.jp/xyz/kokuarea_minkankunren/8/221/*.geojson",
    async (route) => {
      const mode = gsiFixtureStateByPage.get(page)?.mode ?? "valid";
      const isTile103 = route.request().url().endsWith("/103.geojson");
      if (mode === "http-error-with-peer-pending") {
        if (isTile103) {
          await route.fulfill({ status: 503, body: "unavailable" });
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        if (route.request().failure() !== null) return;
      }
      if (mode === "http-error") {
        await route.fulfill({ status: 503, body: "unavailable" });
        return;
      }
      if (mode === "oversized") {
        await route.fulfill({
          status: 200,
          contentType: "application/geo+json",
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Content-Length": "not-a-number",
          },
          body: " ".repeat(256_001),
        });
        return;
      }
      const basePayload = isTile103
        ? gsiAirspaceTile103Fixture
        : gsiAirspaceTile104Fixture;
      const payload = gsiPayloadForMode(basePayload, mode, isTile103);
      try {
        await route.fulfill({
          status: 200,
          contentType: "application/geo+json",
          headers: { "Access-Control-Allow-Origin": "*" },
          body: JSON.stringify(payload),
        });
      } catch (error) {
        if (mode === "http-error-with-peer-pending") return;
        throw error;
      }
    },
  );
}

async function reloadWithGsiFixtureMode(
  page: Page,
  mode: GsiFixtureMode,
  state: WebState,
): Promise<void> {
  setGsiFixtureMode(page, mode);
  await page.route("**/api/application-session", async (route) => {
    const bootstrap = await (await route.fetch()).json();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...bootstrap, state: state }),
    });
  }, { times: 1 });
  await page.reload();
}

const twoConnectedRouteCandidatesKml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Grouped routes</name>
    <Folder>
      <name>RJFM→RJFO①</name>
      <Placemark><name>Outbound 1</name><LineString><coordinates>
        131.4486111111,31.8772222222,0
        131.5100000000,32.2000000000,0
        131.5800000000,32.6500000000,0
      </coordinates></LineString></Placemark>
      <Placemark><name>OUT TURN</name><Point><coordinates>
        131.5800000000,32.6500000000,0
      </coordinates></Point></Placemark>
      <Placemark><name>Outbound 2</name><LineString><coordinates>
        131.5800000000,32.6500000000,0
        131.7372222222,33.4794444444,0
      </coordinates></LineString></Placemark>
    </Folder>
    <Folder>
      <name>RJFO→RJFM①</name>
      <Placemark><name>Inbound 1</name><LineString><coordinates>
        131.7372222222,33.4794444444,0
        131.5200000000,32.7000000000,0
      </coordinates></LineString></Placemark>
      <Placemark><name>HOME TURN</name><Point><coordinates>
        131.5200000000,32.7000000000,0
      </coordinates></Point></Placemark>
      <Placemark><name>Inbound 2</name><LineString><coordinates>
        131.5200000000,32.7000000000,0
        131.4486111111,31.8772222222,0
      </coordinates></LineString></Placemark>
    </Folder>
  </Document>
</kml>`;

const sameNamedConnectedRouteCandidatesKml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Duplicate routes</name>
    <Folder><name>Outbound</name><Folder><name>Route</name>
      <Placemark><name>Outbound 1</name><LineString><coordinates>
        131.4486111111,31.8772222222,0 131.5800000000,32.6500000000,0
      </coordinates></LineString></Placemark>
      <Placemark><name>Outbound 2</name><LineString><coordinates>
        131.5800000000,32.6500000000,0 131.7372222222,33.4794444444,0
      </coordinates></LineString></Placemark>
    </Folder></Folder>
    <Folder><name>Inbound</name><Folder><name>Route</name>
      <Placemark><name>Inbound 1</name><LineString><coordinates>
        131.7372222222,33.4794444444,0 131.5200000000,32.7000000000,0
      </coordinates></LineString></Placemark>
      <Placemark><name>Inbound 2</name><LineString><coordinates>
        131.5200000000,32.7000000000,0 131.4486111111,31.8772222222,0
      </coordinates></LineString></Placemark>
    </Folder></Folder>
  </Document>
</kml>`;

const twoConnectedRouteCandidatesKmz = Buffer.from(
  "UEsDBBQAAAAIAKqxEF1jGYFVZQEAAEMFAAAHAAAAZG9jLmttbKWUXXKCMBSF311FhmdL+FNoJ+JLa3+mFsfqAihkLKMkDoTaFfS9XUHX5kp6NaC0DgPY+5K58E1yzuUQMnyPV+iNJmnE2UDRVU1BlAU8jNhioMxnowtHGbodsgQKSJYOlFch1lcYbzYbla8pW0SpyqjAQGBDNRS3gxC55kEWUyZ2DbTMj6l7m/BsTUMEi6ApwfuH8v2Ir0KayKbApw+j8fbjCxZv+/ldxoGYrPyAxn6ydCXsZeKFZyxEeg6Sx4jRZ5GADZcEnCdgyIdjix0Q0k1dtSynr++rC51j24asrvYL6+laXl0TLGqH7g/mlLF+7wQjuKyE4LJGfLRUaXI+Q7P59KmwOOERTLjaXWs9+YZNpBTzNlrNu1aRxGzz8CFMU7XsS0vWWYMkuJyuqqh5Mmrj+qjds3OSVmspH5BRHpB9mrR/RujOG9+0y1BbQc0zVAyyZYTqBDX8s8+NEMHHu43sLj33B1BLAQIUAxQAAAAIAKqxEF1jGYFVZQEAAEMFAAAHAAAAAAAAAAAAAACAAQAAAABkb2Mua21sUEsFBgAAAAABAAEANQAAAIoBAAAAAA==",
  "base64",
);

const multiDocumentKmz = Buffer.from(
  "UEsDBBQAAAAIAG0kCl36V3yWdAAAAJwAAAAJAAAAZmlyc3Qua21sTY1BCgMhDEWvMsx6MKi7kuYEXRR6ApmmU1HjoAF7/NKu3H14vPcxlbx8SpZ+Xd+q5wVgjGHqyXLEboQVUsngjFsJ7znsXEJLhBIK0yu2rgj/jbco/NAW5SDca23PKEG5k/V283ax3m3eIcwIYZZgyv9O6QtQSwMEFAAAAAgAbSQKXeGCuSN0AAAAnQAAAAoAAABzZWNvbmQua21sTY1BCsMgEEWvErIODuouTOcEXRR6AjFDIuoYVLDHL+3K5efx3seY0/LJSdpjvXq/d4Axhio3yxmaEu4QcwKjzEr4Ss5zdjUSistMjX2RA+E/8BmE370GOQl9KfUI4jo30lZvVi/ams0ahBkhzBJM/d8rfQFQSwECFAMUAAAACABtJApd+ld8lnQAAACcAAAACQAAAAAAAAAAAAAAgAEAAAAAZmlyc3Qua21sUEsBAhQDFAAAAAgAbSQKXeGCuSN0AAAAnQAAAAoAAAAAAAAAAAAAAIABmwAAAHNlY29uZC5rbWxQSwUGAAAAAAIAAgBvAAAANwEAAAAA",
  "base64",
);

const displayCellFields = [
  "pa", "toat", "cas", "tas", "tc", "variation", "mc", "wind", "wca",
  "mh", "distance", "gs", "ete", "eto", "ato", "ate", "fuel",
] as const satisfies ReadonlyArray<keyof NavLogDisplayRow>;

async function expectDisplayProjectionToMatchWebTable(page: Page): Promise<void> {
  const state = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error(`state request failed: ${response.status}`);
    return await response.json() as WebState;
  });
  const expectedRows = state.outcome?.display_rows.filter((row, index, rows) =>
    row.row_type !== "LEG_SEPARATOR" || index < rows.length - 1);
  if (expectedRows === undefined) throw new Error("calculated display rows are missing");
  const actualRows = await page.locator(".nav-log-table tbody tr[data-row-type]").evaluateAll(
    (rows) => rows.map((row) => ({
      rowType: row.getAttribute("data-row-type"),
      sequence: Number(row.getAttribute("data-row-sequence")),
      values: Array.from(row.querySelectorAll<HTMLElement>("td[data-display-text]:not(.vor-reference-cell):not(.nav-log-sea-cell)"))
        .map((cell) => cell.dataset.displayText ?? ""),
    })),
  );

  expect(actualRows).toHaveLength(expectedRows.length);
  expectedRows.forEach((row, index) => {
    expect(actualRows[index]?.rowType).toBe(row.row_type);
    expect(actualRows[index]?.sequence).toBe(row.sequence);
    if (row.row_type === "LEG_SEPARATOR") {
      expect(actualRows[index]?.values).toEqual([]);
      return;
    }
    expect(actualRows[index]?.values).toEqual([
      row.from_name,
      row.to_name,
      ...displayCellFields.map((field) => {
        const cell = row[field];
        if (typeof cell !== "object" || cell === null || !("text" in cell)) {
          throw new Error(`display field ${field} is not a display cell`);
        }
        const text = cell.text ?? "";
        return field === "distance" || field === "ete" ? text.replace(/\.0(?=\s|$)/g, "") : text;
      }),
    ]);
  });
}

type LegacyCalculationOptions = { ftd?: boolean; backtrackedEoc?: boolean };

async function prepareNavLog(page: Page, options: LegacyCalculationOptions = {}) {
  await importKmlCandidate(page);
  await confirmImportedDraft(page);
  if (options.ftd) {
    await page.getByLabel("気象モード").selectOption("FTD");
    await page.getByLabel("地上風向 ° FROM").fill("360");
    await page.getByLabel("地上風速 kt").fill("15");
    await page.getByLabel("5,000 ft風向 ° FROM").fill("270");
    await page.getByLabel("5,000 ft風速 kt").fill("30");
  }
  const cruiseAltitudes = page.locator(".altitude-candidate-select");
  const editableAltitudes = page.getByLabel(/出発Legの計画高度$/);
  if (options.backtrackedEoc) {
    for (const select of await cruiseAltitudes.all()) await select.selectOption("custom");
    for (const input of await editableAltitudes.all()) await input.fill("7500");
  } else {
    for (const input of await editableAltitudes.all()) await input.fill("4500");
    for (const select of await cruiseAltitudes.all()) await select.selectOption({ index: 0 });
  }
  await page.getByLabel("今回採用する場周経路高度").fill("1300");
}

async function calculateNavLog(page: Page, options?: LegacyCalculationOptions) {
  await prepareNavLog(page, options);
  await page.getByRole("button", { name: "NAV LOGを作る", exact: true }).click();
  await expect(page.locator(".nav-log-table")).toBeVisible();
}

test("paste dialog keeps keyboard focus and returns it to the trigger", async ({ page }) => {
  await page.goto("/");
  const openPaste = page.getByRole("button", { name: "Google Earth からペースト" });
  await openPaste.click();
  const dialog = page.getByRole("dialog", { name: "KML/XMLを貼り付け" });
  const textbox = dialog.getByRole("textbox");
  await expect(textbox).toBeFocused();
  for (let index = 0; index < 5; index += 1) {
    await page.keyboard.press("Tab");
    await expect(dialog.locator(":focus")).toHaveCount(1);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(openPaste).toBeFocused();
});

test("Planning altitude candidates persist when arrival pattern altitude changes", async ({ page }) => {
  await page.goto("/");
  await importKmlCandidate(page);
  await confirmImportedDraft(page);
  await expect(routeEndpoint(page, "TO")).toHaveText(/RJFO/);

  await expect(page.locator(".timeline-stop[data-node-role=VISUAL_REPORTING_POINT]")).toHaveCount(1);
  const altitudeInputs = page.locator(".timeline-stop:not([data-node-role=VISUAL_REPORTING_POINT]) .table-number-input");
  const vrepAltitudeInput = page.locator(".timeline-stop[data-node-role=VISUAL_REPORTING_POINT] .table-number-input");
  await expect(altitudeInputs.first()).toHaveValue("3000");
  await altitudeInputs.first().fill("");
  await expect(altitudeInputs.first()).toHaveValue("");
  await expect(vrepAltitudeInput).toHaveValue("1500");
  for (let index = 0; index < await altitudeInputs.count(); index += 1) {
    await altitudeInputs.nth(index).fill("4500");
  }
  const altitudeCandidates = page.locator(".altitude-candidate-select");
  const firstAltitudeCandidate = await altitudeCandidates
    .first()
    .locator("option")
    .first()
    .getAttribute("value");
  if (firstAltitudeCandidate === null) throw new Error("Altitude candidate is missing");
  for (let index = 0; index < await altitudeCandidates.count(); index += 1) {
    await altitudeCandidates.nth(index).selectOption({ index: 0 });
  }
  const cruiseAltitude = page.getByLabel(/出発Legの巡航高度候補/).first();
  // TC/MC are absent before calculation; VAR is verified in the resulting NAV LOG below.
  await expect(page.locator(".timeline-leg-metrics").filter({ hasText: /TC|MC/ })).toHaveCount(0);
  const cruiseCandidate = await cruiseAltitude.locator("option").first().getAttribute("value");
  if (cruiseCandidate === null) {
    throw new Error("Cruise altitude candidate is missing");
  }
  await cruiseAltitude.selectOption(cruiseCandidate);
  const patternAltitude = page.getByLabel("今回採用する場周経路高度");
  const arrivalRow = page.locator(".timeline-stop").last();
  await expect(page.locator(".input-rail").getByLabel("今回採用する場周経路高度")).toHaveCount(0);
  await expect(arrivalRow.getByLabel("今回採用する場周経路高度")).toBeVisible();
  await expect(arrivalRow.getByText("飛行場標高", { exact: true })).toBeVisible();
  await expect(arrivalRow.getByText("17 ft MSL", { exact: true })).toBeVisible();
  // The compact arrival row retains adopted altitude and airport elevation, not duplicate reference prose.
  await expect(patternAltitude).toHaveValue("1000");
  await expect(page.getByRole("button", { name: "目的空港・場周高度を確定" })).toHaveCount(0);
  await patternAltitude.fill("");
  await expect(patternAltitude).toHaveAttribute("aria-invalid", "true");
  await patternAltitude.fill("1000");
  await expect(patternAltitude).toHaveAttribute("aria-invalid", "false");
  const patternUpdate = page.waitForRequest(
    (request) => request.url().endsWith("/api/project")
      && request.method() === "PUT",
  );
  await patternAltitude.fill("1300");
  const patternPayload = (await patternUpdate).postDataJSON() as Record<string, unknown>;
  expect(patternPayload.selected_pattern_altitude_ft_msl).toBe(1300);
  await expect(patternAltitude).toHaveValue("1300");
  await expect(altitudeCandidates.first()).toHaveValue(firstAltitudeCandidate);
  await expect(vrepAltitudeInput).toHaveValue("1800");
  await expect(cruiseAltitude).toHaveValue(cruiseCandidate);
  await expect(page.locator(".timeline-altitude .field-error")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "NAV LOGを作る", exact: true })).toBeEnabled();
});

test("Legacy calculation reports progress and focuses the completed NAV LOG", async ({ page }) => {
  await page.goto("/");
  await prepareNavLog(page);
  let releaseCalculationRequest = () => {};
  const calculationRequestReleased = new Promise<void>((resolve) => {
    releaseCalculationRequest = resolve;
  });
  await page.route("**/api/calculation-jobs", async (route) => {
    await calculationRequestReleased;
    await route.continue();
  }, { times: 1 });
  const calculateButton = page.locator(".status-actions .primary-button");
  await expect(calculateButton).toHaveText("NAV LOGを作る");
  await calculateButton.click();
  const calculationProgress = page.getByRole("status", { name: "NAV LOGを計算中" });
  await expect(calculationProgress).toBeVisible();
  await expect(calculateButton).toHaveText("NAV LOGを計算中…");
  releaseCalculationRequest();
  await expect(page.getByLabel("計算済みNAV LOG")).toBeFocused({ timeout: 30_000 });
  await expect(calculationProgress).toBeHidden();
});

test("Legacy NAV LOG displays adopted altitude, variation and wind", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-23T00:00:00Z"));
  await page.goto("/");
  await calculateNavLog(page);
  const firstAltitudeCandidate = await page.locator(".altitude-candidate-select").first().inputValue();
  const firstRow = page.locator(".nav-log-table .nav-leg-detail-row").first();
  await expect(
    page.locator(".nav-log-table").getByLabel(/計画高度$/).first(),
  ).toHaveValue(firstAltitudeCandidate);
  const variation = await page.getByRole("columnheader", { name: "VAR", exact: true })
    .evaluate((header: HTMLTableCellElement) => header.cellIndex);
  await expect(page.locator(".nav-leg-heading-row").first().locator("td").nth(variation)).toHaveText("+8");
  const windInputs = firstRow.locator(".nav-log-wind-inputs");
  const windDirectionInput = firstRow.getByLabel(/手動風向$/);
  const windSpeedInput = firstRow.getByLabel(/手動風速$/);
  await expect(windInputs).toBeVisible();
  await expect(windDirectionInput).toBeVisible();
  await expect(windSpeedInput).toBeVisible();
  await expect(windDirectionInput).toHaveAttribute(
    "placeholder",
    /^(DIR|\d{3})$/,
  );
  await expect(windSpeedInput).toHaveAttribute("placeholder", /^\d{1,2}$/);
  await expect.poll(() => windInputs.evaluate((element) => getComputedStyle(element).opacity)).toBe("1");
  await expect(page.getByLabel("NAV LOG高度ポリシー")).toHaveCount(0);
  await expect(page.getByText("PA = MSL", { exact: true })).toHaveCount(0);
  const finalRow = page.locator(".nav-log-table .nav-destination-info-row");
  const destinationWindSummary = page.getByLabel("目的地空港の風予報");
  await expect(destinationWindSummary).toContainText(/目的地風: \d{3}\/\d{1,2} kt/);
  const destinationWind = (await destinationWindSummary.textContent())
    ?.match(/目的地風: (\d{3}\/\d{1,2}) kt/)?.[1];
  expect(destinationWind).toBeDefined();
  await expect(
    finalRow.getByRole("cell", { name: destinationWind, exact: true }),
  ).toBeVisible();
  await expect(finalRow.getByLabel(/手動風向$/)).toHaveCount(0);
  await expect(finalRow.getByLabel(/手動風速$/)).toHaveCount(0);
  await expect(
    page.locator(".nav-log-table").getByText("自動", { exact: true }),
  ).toHaveCount(0);
  await expectDisplayProjectionToMatchWebTable(page);
});

async function reloadWithCurrentRjfmGuidance(
  page: Page,
  guidance: RjfmDepartureGuidance = rjfmDepartureGuidanceFixture,
): Promise<WebState> {
  const guidanceState = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error(`state request failed: ${response.status}`);
    return await response.json() as WebState;
  });
  if (guidanceState.outcome === null) throw new Error("calculation outcome is missing");
  guidanceState.outcome.rjfm_departure_guidance = guidance;
  guidanceState.rjfmMapReference = rjfmMapReferenceFixture;
  guidanceState.readiness.calculationIsCurrent = true;
  await page.route("**/api/application-session", async (route) => {
    const bootstrap = await (await route.fetch()).json();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...bootstrap, state: guidanceState }),
    });
  }, { times: 1 });
  await page.reload();
  return guidanceState;
}

async function importKmlCandidate(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Google Earth からペースト" }).click();
  const dialog = page.getByRole("dialog", { name: "KML/XMLを貼り付け" });
  await dialog.getByRole("textbox").fill(kml);
  await dialog.getByRole("button", { name: "貼付KMLを読み込む" }).click();
  await expect(dialog).toBeHidden();
  await expectImportedDraft(page);
}

test.beforeEach(async ({ page, request }) => {
  await observeLegacySession(page);
  await disableClipboardRead(page);
  const reset = await request.delete("/api/session");
  expect(reset.status()).toBe(204);
  await installGsiAirspaceRoute(page);
});

test("#774 legacy list keeps missing values last and preserves ties across dates and within name groups", async ({ page }) => {
  const ids = Array.from({ length: 6 }, () => crypto.randomUUID());
  await page.route("**/api/application-session", async route => {
    const response = await route.fetch();
    const payload = await response.json();
    const common = { kind: "SAVED", status: "DRAFT", revision: 1 };
    const updatedAt = "2026-12-01T00:00:00Z";
    payload.state.savedProjects = [
      { ...common, id: ids[5], name: "Loop", updatedAt, departureAirportId: "RJFS", destinationAirportId: "RJFS" },
      { ...common, id: ids[0], name: "A", updatedAt },
      { ...common, id: ids[1], name: "B", flightDate: "2026-06-20", updatedAt: "2026-11-01T00:00:00Z", departureAirportId: "RJFM" },
      { ...common, id: ids[2], name: "A", flightDate: "2026-02-30", updatedAt, destinationAirportId: "RJFS" },
      { ...common, id: ids[3], name: "C", flightDate: "2026-04-10" },
      { ...common, id: ids[4], name: "", flightDate: "2026-06-20", updatedAt: "invalid" },
    ];
    await route.fulfill({ response, json: payload });
  });
  await page.goto("/");
  await enterImportWorkflow(page);
  await openProjectMenu(page);
  const direction = page.getByRole("button", { name: /^並び順/ });
  const expectOrder = async (indices: number[]) => {
    const rows = await page.locator("[data-project-open]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-project-open")));
    expect(rows).toEqual(indices.map(i => ids[i]));
  };
  const dates = page.locator(".saved-project-date");
  await expect(page.getByRole("radio", { name: "名称" })).toBeChecked();
  await expect(page.locator(".saved-project-pair")).toHaveText(["RJFS ↔ RJFS", "空港未設定"]);
  await expectOrder([5, 3, 1, 0, 2, 4]);
  await expect(dates).toHaveText(["計画日 —", "計画日 2026-04-10", "計画日 2026-06-20", "計画日 —", "計画日 —", "計画日 2026-06-20"]);
  await direction.click();
  await expectOrder([5, 0, 2, 1, 3, 4]);
  await page.getByRole("radio", { name: "計画日" }).check();
  await expectOrder([3, 1, 4, 5, 0, 2]);
  await expect(dates.filter({ hasText: /^更新/ })).toHaveCount(0);
  await expect(page.getByText("計画日 —", { exact: true })).toHaveCount(3);
  await direction.click();
  await expectOrder([1, 4, 3, 5, 0, 2]);
  await page.getByRole("radio", { name: "更新日時" }).check();
  await expectOrder([5, 0, 2, 1, 3, 4]);
  await expect(dates.filter({ hasText: /^計画日/ })).toHaveCount(0);
  await expect(page.getByText("更新 —", { exact: true })).toHaveCount(2);
  await direction.click();
  await expectOrder([1, 5, 0, 2, 3, 4]);
});

test("#529 Legacy reload preserves the explicit save as the New comparison baseline", async ({ page }) => {
  await page.goto("/");
  await enterImportWorkflow(page);
  await page.locator("#route-file").setInputFiles("e2e/fixtures/terrain/sea-route.kml");
  await confirmImportedDraft(page);
  for (const input of await page.locator('input[aria-label$="出発Legの計画高度"]').all()) {
    await input.fill("2500");
  }
  const save = async () => {
    await openProjectMenu(page);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
  };
  await save();
  const fuel = page.getByLabel("FUEL gal", { exact: true });
  await fuel.fill("74");
  await expect.poll(() => page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("autonavlog.working-session.v1")!).working.project.total_usable_fuel_gal)).toBe(74);
  await page.reload();
  await expect(fuel).toHaveValue("74");
  const dialogs: string[] = [];
  page.on("dialog", async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  const newWork = page.getByRole("button", { name: "新規", exact: true });
  await newWork.click();
  await expect(fuel).toHaveValue("74");
  expect(dialogs).toHaveLength(1);
  await save();
  await page.reload();
  await expect(fuel).toHaveValue("74");
  await newWork.click();
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
  expect(dialogs).toHaveLength(1);
});

test("desktop workflow renders without the removed A4 output", async ({ page }, testInfo) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await enterImportWorkflow(page);
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
  await expect(page.locator("body")).not.toBeEmpty();
  await openProjectMenu(page);
  await expect(page.getByLabel("TO", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("RUN UP あり")).toHaveCount(0);
  await expect(page.getByLabel("QNH値")).toHaveCount(0);
  await expect(
    page.locator("[data-nextjs-dialog], .vite-error-overlay, #webpack-dev-server-client-overlay"),
  ).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("implementation-desktop.png"),
    fullPage: false,
  });

  await calculateNavLog(page);
  await expect(routeEndpoint(page, "TO")).toHaveText(/^RJFO\b/);
  await expect(page.getByLabel("RUN UP あり")).toBeChecked();
  await expect(page.getByLabel("ノーズフェアリング (OFF -10 kt)")).not.toBeChecked();
  await expect(page.getByLabel("A/C ON (巡航速度 -2 kt)")).toBeChecked();

  await expect(
    page.locator(".issue-item[data-issue-code=PATTERN_ALTITUDE_REQUIRED]"),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "A4転記補助HTMLを出力" })).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("implementation-calculated.png"),
    fullPage: true,
  });

  // Render a deliberately failed display cell through the same Web component.
  // This keeps the visual contract explicit: only UNAVAILABLE says 未取得 and
  // receives the bold red treatment; a neighboring BLANK remains truly empty.
  const unavailableState = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error(`state request failed: ${response.status}`);
    const next = await response.json() as WebState;
    const destination = next.outcome?.display_rows.find(
      (row) => row.row_type === "DESTINATION_INFO",
    );
    if (destination === undefined) throw new Error("destination display row is missing");
    destination.cas = {
      state: "UNAVAILABLE",
      text: "未取得",
      effective_value: null,
      reason_code: "E2E_TRUE_FAILURE",
      manual: false,
    };
    return next;
  });
  await page.route("**/api/application-session", async (route) => {
    const bootstrap = await (await route.fetch()).json();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...bootstrap, state: unavailableState }),
    });
  }, { times: 1 });
  await page.reload();
  const unavailableCell = page.locator(
    '.nav-destination-info-row [data-cell-state="UNAVAILABLE"]',
  );
  await expect(unavailableCell).toHaveText("未取得");
  const unavailableStyle = await unavailableCell.evaluate((element) => {
    const style = getComputedStyle(element);
    return { fontWeight: style.fontWeight, backgroundColor: style.backgroundColor };
  });
  expect(Number(unavailableStyle.fontWeight)).toBeGreaterThanOrEqual(700);
  expect(unavailableStyle.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
  const blankCell = page.locator(
    '.nav-destination-info-row [data-cell-state="BLANK"]',
  ).first();
  await expect(blankCell).toHaveText("");
  await expect(blankCell).not.toHaveClass(/unavailable-value/);

  expect(pageErrors).toEqual([]);
});

test("tab last-good calculation survives reload and cookie loss until explicit delete", async ({
  context,
  page,
}, testInfo) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("/");
  await enterImportWorkflow(page);
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
  const initiallyHasProject = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error(`state request failed: ${response.status}`);
    return ((await response.json()) as WebState).project !== null;
  });
  if (initiallyHasProject) page.once("dialog", (dialog) => dialog.accept());
  await Promise.all([
    page.waitForNavigation(),
    page.getByRole("button", { name: "新規" }).click(),
  ]);
  await enterImportWorkflow(page);
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(async () => {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error(`state request failed: ${response.status}`);
    return ((await response.json()) as WebState).project;
  })).toBeNull();

  await calculateNavLog(page, { ftd: true });
  const calculated = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error(`state request failed: ${response.status}`);
    return await response.json() as WebState;
  });
  if (calculated.project === null || calculated.outcome === null) {
    throw new Error("calculated Project and outcome are required");
  }
  const projectId = calculated.project.id;
  expect(calculated.savedProjects.some((project) => project.id === projectId)).toBe(false);
  const saved = page.waitForResponse(response =>
    response.url().endsWith("/api/projects/save") && response.ok());
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await saved;
  await expect(page.locator("[data-project-open][aria-current]")).toHaveAttribute("data-project-open", projectId);

  await page.reload();
  await expect(page.getByLabel("計算済みNAV LOG")).toBeVisible();
  await expect(page.locator("[data-project-open][aria-current]")).toHaveAttribute("data-project-open", projectId);

  await context.clearCookies();
  await page.reload();
  await expect(page.getByLabel("計算済みNAV LOG")).toBeVisible();
  const cookieRestored = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error(`state request failed: ${response.status}`);
    return await response.json() as WebState;
  });
  expect(cookieRestored.project?.id).toBe(projectId);
  expect(cookieRestored.outcome).toEqual(calculated.outcome);
  expect(cookieRestored.destinationWind).toEqual(calculated.destinationWind);
  await page.screenshot({
    path: testInfo.outputPath("issue94-cookie-restored.png"),
    fullPage: true,
  });

  // Edit through the UI: same-tab recovery intentionally outranks backend copies.
  const edited = page.waitForResponse(response =>
    response.url().endsWith("/api/project") && response.ok() &&
    response.request().method() === "PUT");
  await page.getByLabel("FUEL gal").fill(String(calculated.project.total_usable_fuel_gal - 1));
  const stale = await (await edited).json() as WebState;
  expect(stale.outcome).not.toBeNull();
  expect(stale.readiness.calculationIsCurrent).toBe(false);

  await page.reload();
  await expect(page.locator(".status-rail")).toContainText("FUELを変更");
  await expect(page.locator(".status-actions .primary-button")).toBeEnabled();
  await expect(page.getByLabel("計算済みNAV LOG")).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("issue94-stale-last-good.png"),
    fullPage: true,
  });

  page.once("dialog", (dialog) => dialog.accept());
  await openProjectMenu(page);
  const deleteButton = page.locator(`[data-project-delete="${projectId}"]`);
  const deleteButtonLayout = await deleteButton.evaluate((button) => {
    const icon = button.querySelector("svg");
    const buttonRect = button.getBoundingClientRect();
    const iconRect = icon?.getBoundingClientRect();
    return {
      buttonWidth: buttonRect.width,
      iconWidth: iconRect?.width ?? 0,
      paddingLeft: getComputedStyle(button).paddingLeft,
      paddingRight: getComputedStyle(button).paddingRight,
    };
  });
  expect(deleteButtonLayout).toEqual({
    buttonWidth: 40,
    iconWidth: 18,
    paddingLeft: "0px",
    paddingRight: "0px",
  });
  await deleteButton.click();
  await expect(page.getByText("保存済みプロジェクトを削除しました。", { exact: true })).toBeVisible();
  await context.clearCookies();
  await page.reload();
  await expect(page.getByLabel("計算済みNAV LOG")).toHaveCount(0);
  await expect(page.locator(`[data-project-open="${projectId}"]`)).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test("valid planning drafts autosave before calculation and coalesce rapid edits", async ({
  context,
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("/");
  await importKmlCandidate(page);
  await confirmImportedDraft(page);

  const routeAltitudes = page.locator(
    ".timeline-stop:not([data-node-role=VISUAL_REPORTING_POINT]) .table-number-input",
  );
  await expect(routeAltitudes).toHaveCount(3);
  const requests: Array<Record<string, unknown>> = [];
  let releaseFirstResponse = () => {};
  let markFirstResponseReady = () => {};
  const firstResponseReleased = new Promise<void>((resolve) => {
    releaseFirstResponse = resolve;
  });
  const firstResponseReady = new Promise<void>((resolve) => {
    markFirstResponseReady = resolve;
  });
  await page.route("**/api/project", async (route) => {
    if (route.request().method() !== "PUT") {
      await route.continue();
      return;
    }
    requests.push(route.request().postDataJSON() as Record<string, unknown>);
    if (requests.length === 1) {
      const response = await route.fetch();
      markFirstResponseReady();
      await firstResponseReleased;
      await route.fulfill({ response });
      return;
    }
    await route.continue();
  });

  await page.getByLabel("FUEL gal").fill("80");
  await firstResponseReady;
  const firstPayload = requests[0] as {
    sections: Array<{ planned_altitude_ft_msl: number }>;
  };
  const canonicalSecondAltitude = firstPayload.sections[1]?.planned_altitude_ft_msl;
  await page.getByLabel("FUEL gal").fill("81");
  await page.getByLabel("FUEL gal").fill("77.5");
  await page.getByLabel("ETD JST").fill("10:10");
  await page.getByLabel("ETD JST").fill("10:15");
  await routeAltitudes.first().fill("4500");
  await routeAltitudes.first().fill("5500");
  await routeAltitudes.nth(1).fill("");
  await page.waitForTimeout(350);
  expect(requests).toHaveLength(1);

  const coalescedResponse = page.waitForResponse((response) => {
    if (!response.url().endsWith("/api/project") || !response.ok()) return false;
    const body = response.request().postDataJSON() as Record<string, unknown>;
    return body.total_usable_fuel_gal === 77.5;
  });
  releaseFirstResponse();
  const coalesced = await coalescedResponse;
  const coalescedPayload = coalesced.request().postDataJSON() as {
    departure_time_jst: string;
    sections: Array<{ planned_altitude_ft_msl: number }>;
  };
  expect(coalescedPayload.departure_time_jst).toBe("10:15");
  expect(coalescedPayload.sections[0]?.planned_altitude_ft_msl).toBe(5500);
  expect(coalescedPayload.sections[1]?.planned_altitude_ft_msl).toBe(
    canonicalSecondAltitude,
  );

  const correctedResponse = page.waitForResponse((response) => {
    if (!response.url().endsWith("/api/project") || !response.ok()) return false;
    const body = response.request().postDataJSON() as {
      sections?: Array<{ planned_altitude_ft_msl: number }>;
    };
    return body.sections?.[1]?.planned_altitude_ft_msl === 6500;
  });
  await routeAltitudes.nth(1).fill("6500");
  await correctedResponse;

  await page.reload();
  await expect(page.getByLabel("FUEL gal")).toHaveValue("77.5");
  await expect(page.getByLabel("ETD JST")).toHaveValue("10:15");
  await expect(routeAltitudes.first()).toHaveValue("5500");
  await expect(routeAltitudes.nth(1)).toHaveValue("6500");
  await expect(page.getByLabel("計算済みNAV LOG")).toHaveCount(0);

  await context.clearCookies();
  await page.reload();
  await expect(page.getByLabel("FUEL gal")).toHaveValue("77.5");
  await expect(page.getByLabel("ETD JST")).toHaveValue("10:15");
  await expect(routeAltitudes.first()).toHaveValue("5500");
  await expect(routeAltitudes.nth(1)).toHaveValue("6500");
  await expect(page.getByLabel("計算済みNAV LOG")).toHaveCount(0);

  let checkpointRequested = false;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/projects/save")) {
      checkpointRequested = true;
    }
  });
  await routeAltitudes.nth(1).fill("");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText(
    "すべてのLegに計画高度を入力してください",
  );
  expect(checkpointRequested).toBe(false);
  await expect(routeAltitudes.nth(1)).toHaveValue("");
  await page.reload();
  await expect(routeAltitudes.nth(1)).toHaveValue("");
  expect(pageErrors).toEqual([]);
});

test("draft autosave failure keeps the local value and a manual save flushes its retry", async ({
  page,
}) => {
  await page.goto("/");
  await importKmlCandidate(page);
  await confirmImportedDraft(page);
  const routeAltitudes = page.locator(
    ".timeline-stop:not([data-node-role=VISUAL_REPORTING_POINT]) .table-number-input",
  );
  await expect(routeAltitudes).toHaveCount(3);
  const altitudeSaved = page.waitForResponse((response) => {
    if (!response.url().endsWith("/api/project") || !response.ok()) return false;
    const body = response.request().postDataJSON() as {
      sections?: Array<{ phase: string; planned_altitude_ft_msl: number }>;
    };
    const editableSections = body.sections?.filter(
      (section) => section.phase !== "VISUAL_ARRIVAL",
    );
    return Boolean(
      editableSections?.length
      && editableSections.every((section) => section.planned_altitude_ft_msl === 4500),
    );
  });
  for (let index = 0; index < await routeAltitudes.count(); index += 1) {
    await routeAltitudes.nth(index).fill("4500");
  }
  await altitudeSaved;

  await page.route("**/api/project", async (route) => {
    if (route.request().method() !== "PUT") {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "TEST_AUTOSAVE_FAILURE", message: "failure" } }),
    });
  }, { times: 1 });
  const fuel = page.getByLabel("FUEL gal");
  await fuel.fill("76");
  await expect(page.getByRole("alert")).toContainText("プロジェクトを自動保存できませんでした");
  await expect(fuel).toHaveValue("76");

  const requestOrder: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "PUT" && request.url().endsWith("/api/project")) {
      requestOrder.push("draft");
    }
    if (request.method() === "POST" && request.url().endsWith("/api/projects/save")) {
      requestOrder.push("checkpoint");
    }
  });
  const saved = page.waitForResponse(
    (response) => response.url().endsWith("/api/projects/save") && response.ok(),
  );
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await saved;
  expect(requestOrder.slice(-2)).toEqual(["draft", "checkpoint"]);
  await page.reload();
  await expect(fuel).toHaveValue("76");
});

test("manual save flushes a pending destination pattern exactly once before checkpoint", async ({
  page,
}) => {
  await page.goto("/");
  await importKmlCandidate(page);
  await confirmImportedDraft(page);

  const routeAltitudes = page.locator(
    ".timeline-stop:not([data-node-role=VISUAL_REPORTING_POINT]) .table-number-input",
  );
  await expect(routeAltitudes).toHaveCount(3);
  const altitudeSaved = page.waitForResponse((response) => {
    if (!response.url().endsWith("/api/project") || !response.ok()) return false;
    const body = response.request().postDataJSON() as {
      sections?: Array<{ phase: string; planned_altitude_ft_msl: number }>;
    };
    const editableSections = body.sections?.filter(
      (section) => section.phase !== "VISUAL_ARRIVAL",
    );
    return Boolean(
      editableSections?.length
      && editableSections.every((section) => section.planned_altitude_ft_msl === 4500),
    );
  });
  for (let index = 0; index < await routeAltitudes.count(); index += 1) {
    await routeAltitudes.nth(index).fill("4500");
  }
  await altitudeSaved;

  const requestOrder: string[] = [];
  const draftPayloads: Record<string, unknown>[] = [];
  page.on("request", (request) => {
    if (request.method() === "PUT" && request.url().endsWith("/api/project")) {
      requestOrder.push("draft");
      draftPayloads.push(request.postDataJSON() as Record<string, unknown>);
    }
    if (request.method() === "POST" && request.url().endsWith("/api/projects/save")) {
      requestOrder.push("checkpoint");
    }
  });
  const patternAltitude = page.getByLabel("今回採用する場周経路高度");
  await patternAltitude.fill("1300");
  const saved = page.waitForResponse(
    (response) => response.url().endsWith("/api/projects/save") && response.ok(),
  );
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await saved;
  await page.waitForTimeout(700);

  expect(requestOrder).toEqual(["draft", "checkpoint"]);
  expect(draftPayloads).toHaveLength(1);
  expect(draftPayloads[0]?.selected_pattern_altitude_ft_msl).toBe(1300);
  await page.reload();
  await expect(patternAltitude).toHaveValue("1300");
});

test("tab-only drafts become shared projects only after explicit save", async ({
  page,
}) => {
  await page.goto("/");
  await importKmlCandidate(page);
  await confirmImportedDraft(page);

  const readState = async (): Promise<WebState> => page.evaluate(async () => {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error(`state request failed: ${response.status}`);
    return await response.json() as WebState;
  });
  await expect.poll(async () => {
    const current = await readState();
    return current.project !== null;
  }).toBe(true);
  const latestState = await readState();
  const latest = latestState.project;
  if (!latest) throw new Error("tab Project is missing");
  expect(latest.revision).toBe(0);
  expect(latestState.savedProjects.filter((project) => project.kind === "LATEST")).toHaveLength(0);
  const autoSaved = page.locator(".saved-project-name").and(page.getByText("自動保存", { exact: true }));
  await expect(autoSaved).toHaveCount(0);
  expect(latestState.savedProjects.some(project => project.id === latest.id)).toBe(false);

  const routeAltitudes = page.locator(
    ".timeline-stop:not([data-node-role=VISUAL_REPORTING_POINT]) .table-number-input",
  );
  await expect(routeAltitudes).toHaveCount(3);
  const editableSections = latest.sections.filter(section => section.phase !== "VISUAL_ARRIVAL");
  const altitudeSaved = page.waitForResponse((response) => {
    if (!response.url().endsWith("/api/project") || !response.ok()) return false;
    const body = response.request().postDataJSON() as {
      sections: Array<{ section_id: string; planned_altitude_ft_msl: number }>;
    };
    return editableSections.length > 0 && editableSections.every(section =>
      body.sections.some(input => input.section_id === section.id && input.planned_altitude_ft_msl === 4500));
  });
  for (let index = 0; index < await routeAltitudes.count(); index += 1) {
    await routeAltitudes.nth(index).fill("4500");
  }
  await altitudeSaved;

  const projectName = `タブから保存-${latest.id.slice(0, 8)}`;
  await openProjectMenu(page);
  await page.getByLabel("プロジェクト", { exact: true }).fill(projectName);
  const saveResponse = page.waitForResponse(
    (response) => response.url().endsWith("/api/projects/save") && response.ok(),
  );
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await saveResponse;
  await expect.poll(async () => {
    const current = await readState();
    return current.savedProjects.find((project) => project.id === latest.id)?.kind;
  }).toBe("SAVED");
  const savedState = await readState();
  expect(savedState.savedProjects.some(
    (project) => project.id === latest.id && project.kind === "SAVED" && project.name === projectName,
  )).toBe(true);
  expect(savedState.savedProjects.find((project) => project.id === latest.id)?.revision).toBe(1);
  expect(savedState.savedProjects.some((project) => project.kind === "LATEST")).toBe(false);
  const savedName = page.locator(`[data-project-open="${latest.id}"] .saved-project-name`);
  await expect(savedName).toHaveText(projectName);
  await expect(autoSaved).toHaveCount(0);

  const postSaveAutosave = page.waitForResponse((response) => {
    if (!response.url().endsWith("/api/project") || !response.ok()) return false;
    const body = response.request().postDataJSON() as { total_usable_fuel_gal?: number };
    return body.total_usable_fuel_gal === 89;
  });
  await page.getByLabel("FUEL gal").fill("89");
  await postSaveAutosave;
  const afterEdit = await readState();
  expect(afterEdit.savedProjects.find((project) => project.id === latest.id)?.revision).toBe(1);

  page.once("dialog", (dialog) => dialog.accept());
  await Promise.all([
    page.waitForNavigation(),
    page.getByRole("button", { name: "新規" }).click(),
  ]);
  await importKmlCandidate(page);
  await confirmImportedDraft(page);
  await expect.poll(async () => {
    const current = await readState();
    return current.project !== null;
  }).toBe(true);
  const afterNew = await readState();
  expect(afterNew.savedProjects.some(
    (project) => project.id === latest.id && project.kind === "SAVED" && project.name === projectName,
  )).toBe(true);
  expect(afterNew.savedProjects.filter((project) => project.kind === "LATEST")).toHaveLength(0);
  await expect(autoSaved).toHaveCount(0);
  await expect(savedName).toHaveText(projectName);

  // Keep the persistent Compose volume clean while exercising explicit deletion.
  page.once("dialog", (dialog) => dialog.accept());
  await openProjectMenu(page);
  await page.locator(`[data-project-delete="${latest.id}"]`).click();
  await expect(page.getByText("保存済みプロジェクトを削除しました。", { exact: true })).toBeVisible();
  await expect(savedName).toHaveCount(0);
});

test("new work replaces only the tab draft and does not create shared Latest", async ({ page }) => {
  await page.goto("/");
  await importKmlCandidate(page);
  await confirmImportedDraft(page);

  const readState = async (): Promise<WebState> => page.evaluate(async () => {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error(`state request failed: ${response.status}`);
    return await response.json() as WebState;
  });
  await expect.poll(async () => {
    const current = await readState();
    return current.project !== null;
  }).toBe(true);
  const first = await readState();
  if (!first.project) throw new Error("first autosaved Project is missing");
  const firstProjectId = first.project.id;
  expect(first.savedProjects.some(
    (project) => project.id === firstProjectId,
  )).toBe(false);

  page.once("dialog", (dialog) => dialog.accept());
  await Promise.all([
    page.waitForNavigation(),
    page.getByRole("button", { name: "新規" }).click(),
  ]);
  await importKmlCandidate(page);
  await confirmImportedDraft(page);

  await expect.poll(async () => {
    const current = await readState();
    return current.project !== null;
  }).toBe(true);
  const second = await readState();
  if (!second.project) throw new Error("second autosaved Project is missing");
  const secondProjectId = second.project.id;
  expect(secondProjectId).not.toBe(firstProjectId);
  expect(second.savedProjects.some(
    (project) => project.id === firstProjectId,
  )).toBe(false);
  expect(second.savedProjects.some(project => project.id === secondProjectId)).toBe(false);

  await page.reload();
  await expect.poll(async () => (await readState()).project?.id).toBe(secondProjectId);
  const restored = await readState();
  expect(restored.savedProjects.some((project) => project.id === firstProjectId)).toBe(false);
  expect(restored.savedProjects.some(
    (project) => project.id === secondProjectId,
  )).toBe(false);
});

test("a newer planning edit prevents a pending destination recalculation transaction", async ({
  page,
}) => {
  await page.goto("/");
  await calculateNavLog(page, { ftd: true });

  let releaseAutosave = () => {};
  let markAutosaveReady = () => {};
  const autosaveReleased = new Promise<void>((resolve) => {
    releaseAutosave = resolve;
  });
  const autosaveReady = new Promise<Record<string, unknown>>((resolve) => {
    markAutosaveReady = () => resolve({});
  });
  let autosavePayload: Record<string, unknown> | null = null;
  await page.route("**/api/project", async (route) => {
    if (route.request().method() !== "PUT") {
      await route.continue();
      return;
    }
    autosavePayload = route.request().postDataJSON() as Record<string, unknown>;
    const response = await route.fetch();
    markAutosaveReady();
    await autosaveReleased;
    await route.fulfill({ response });
  }, { times: 1 });
  const recalculationRequests: Record<string, unknown>[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST"
      && request.url().endsWith("/api/project/recalculate")
    ) {
      recalculationRequests.push(request.postDataJSON() as Record<string, unknown>);
    }
  });

  await page.getByLabel("今回採用する場周経路高度").fill("1400");
  await page.waitForTimeout(100);
  await page.getByLabel("FUEL gal").fill("89");
  await autosaveReady;
  await page.waitForTimeout(350);

  expect(recalculationRequests).toHaveLength(0);
  expect(autosavePayload?.selected_pattern_altitude_ft_msl).toBe(1400);
  expect(autosavePayload?.total_usable_fuel_gal).toBe(89);
  const autosaveCompleted = page.waitForResponse(
    (response) => response.url().endsWith("/api/project")
      && response.request().method() === "PUT",
  );
  releaseAutosave();
  await autosaveCompleted;
  await expect(page.getByLabel("FUEL gal")).toHaveValue("89");
});

test("edited VREP altitude reaches the calculation request and NAV LOG", async ({ page }) => {
  await page.route("**/api/account-link", route => route.fulfill({
    json: { state: "UNLINKED", completed: 0, total: 0, navmateUrl: "https://example.invalid/" },
  }));
  await page.route("**/xyz/dem_png/**", route => route.fulfill({
    contentType: "image/png", path: "e2e/fixtures/terrain/dem-signed.png",
  }));
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await importKmlCandidate(page);
  await confirmImportedDraft(page);
  await page.getByLabel("気象モード").selectOption("FTD");

  await expect(page.locator(".timeline-stop[data-node-role=VISUAL_REPORTING_POINT]")).toHaveCount(1);
  const routeAltitudes = page.locator(".timeline-stop:not([data-node-role=VISUAL_REPORTING_POINT]) .table-number-input");
  await expect(routeAltitudes).toHaveCount(3);
  for (let index = 0; index < await routeAltitudes.count(); index += 1) {
    await routeAltitudes.nth(index).fill("3500");
  }
  const vrepAltitude = page.locator(".timeline-stop[data-node-role=VISUAL_REPORTING_POINT] .table-number-input");
  await expect(vrepAltitude).toHaveValue("1500");
  await vrepAltitude.fill("2100");
  await expect(vrepAltitude).toHaveValue("2100");

  const updateRequest = page.waitForRequest(
    (request) => request.url().endsWith("/api/project") && request.method() === "PUT",
  );
  await page.getByRole("button", { name: "NAV LOGを作る" }).click();
  const payload = (await updateRequest).postDataJSON() as Record<string, unknown>;
  expect(payload.arrival_altitude_mode).toBe("MANUAL_NON_STANDARD_ENTRY");
  expect(payload.manual_vrep_altitude_ft_msl).toBe(2100);
  expect(payload.manual_vrep_reason).toBeNull();

  await expect(page.getByLabel("計算済みNAV LOG")).toBeFocused({ timeout: 30_000 });
  const state = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error(`state request failed: ${response.status}`);
    return await response.json() as WebState;
  });
  const visualResult = state.outcome?.sections.find(
    (section) => section.phase === "VISUAL_ARRIVAL",
  );
  expect(visualResult?.planned_altitude_ft_msl.automatic_value).toBe(2100);
  await expect(
    page.locator(".nav-log-table").getByRole("cell", { name: "2100", exact: true }),
  ).toHaveCount(1);
  await page.screenshot({ path: "/tmp/autonavlog-vrep-v1.5.0.png", fullPage: false });
  expect(pageErrors).toEqual([]);
  expect(
    consoleErrors.filter((message) => !message.includes("401 (Unauthorized)")),
  ).toEqual([]);
});

test("manual calculation clears a recovered destination pattern failure only after success", async ({ page }) => {
  await page.goto("/");
  await importKmlCandidate(page);
  await confirmImportedDraft(page);
  await page.getByLabel("気象モード").selectOption("FTD");
  for (const select of await page.locator(".altitude-candidate-select").all()) {
    await select.selectOption({ index: 0 });
  }
  const calculate = page.getByRole("button", { name: /^NAV LOGを(?:作る|再計算)$/ });
  await calculate.click();
  await expect(page.getByLabel("計算済みNAV LOG")).toBeFocused({ timeout: 30_000 });
  await page.route("**/api/project/recalculate", route => route.fulfill({
    status: 500, contentType: "application/json", body: JSON.stringify({ error: { message: "Test: pattern update failed" } }),
  }));
  await page.getByLabel("今回採用する場周経路高度").fill("1400");
  await expect(page.locator(".app-notification")).toContainText("Test: pattern update failed");
  await page.route("**/api/calculation-jobs", route => route.fulfill({
    status: 500, contentType: "application/json", body: JSON.stringify({ error: { message: "Test: calculation failed" } }),
  }));
  await calculate.click();
  await expect(page.locator(".app-notification")).toContainText("Test: calculation failed");
  await page.getByRole("button", { name: /^その他/ }).click();
  await expect(page.locator("#operation-messages")).toContainText("Test: pattern update failed");
  await page.getByRole("button", { name: /^その他/ }).click();
  await page.unroute("**/api/calculation-jobs");
  await calculate.click();
  await expect(page.getByLabel("計算済みNAV LOG")).toBeFocused({ timeout: 30_000 });
  await page.getByRole("button", { name: /^その他/ }).click();
  await expect(page.locator("#operation-messages")).not.toContainText("Test: pattern update failed");
  const state = await page.evaluate(async () => (await (await fetch("/api/state")).json()) as WebState);
  expect(state.project?.metadata.ui_state?.arrival_plan?.selected_pattern_altitude_ft_msl).toBe(1400);
});

test("destination altitude drafts validate locally and latest valid edit recalculates", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await calculateNavLog(page);

  const recalculationPayloads: Record<string, unknown>[] = [];
  page.on("request", (request) => {
    if (
      request.url().endsWith("/api/project/recalculate") &&
      request.method() === "POST"
    ) {
      recalculationPayloads.push(request.postDataJSON() as Record<string, unknown>);
    }
  });
  const patternAltitude = page.getByLabel("今回採用する場周経路高度");
  await patternAltitude.focus();
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Backspace");
  await expect(patternAltitude).toHaveAttribute("aria-invalid", "true");
  await page.waitForTimeout(750);
  expect(recalculationPayloads).toHaveLength(0);

  const recalculated = page.waitForResponse(
    (response) => response.url().endsWith("/api/project/recalculate")
      && response.request().method() === "POST",
  );
  await page.keyboard.type("1400");
  await page.waitForTimeout(100);
  await page.keyboard.press("Control+A");
  await page.keyboard.type("1500");
  expect((await recalculated).status()).toBe(200);
  await expect.poll(() => recalculationPayloads.length).toBe(1);
  expect(recalculationPayloads[0]?.selected_pattern_altitude_ft_msl).toBe(1500);
  await expect(patternAltitude).toHaveValue("1500");
  await expect(page.locator(".route-timeline .table-number-input").last()).toHaveValue("2000");
});

test("phase-specific TAS drafts on one RCA-split Physical Leg persist independently", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await calculateNavLog(page);

  const tasInputs = page.locator(".nav-log-table").getByLabel(/手動TAS$/);
  await expect.poll(() => tasInputs.count()).toBeGreaterThanOrEqual(2);
  const recalculatedClimb = page.waitForResponse(
    (response) => response.url().endsWith("/api/project/recalculate")
      && response.request().method() === "POST" && response.ok(),
  );
  await tasInputs.nth(0).fill("130");
  await recalculatedClimb;
  await expect(tasInputs.nth(0)).toHaveValue("130");

  const recalculatedCruise = page.waitForResponse(
    (response) => response.url().endsWith("/api/project/recalculate")
      && response.request().method() === "POST" && response.ok(),
  );
  await tasInputs.nth(1).fill("140");
  await recalculatedCruise;
  await expect(tasInputs.nth(0)).toHaveValue("130");
  await expect(tasInputs.nth(1)).toHaveValue("140");

  const edited = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    return await response.json() as WebState;
  });
  if (!edited.project) throw new Error("project is missing");
  const firstSection = edited.project.sections[0];
  expect(firstSection?.manual_tas_kt_by_phase).toEqual({ CLIMB: 130, CRUISE: 140 });
  expect(firstSection?.manual_tas_kt).toBeNull();

  const saved = page.waitForResponse(
    (response) => response.url().endsWith("/api/projects/save") && response.ok(),
  );
  await openProjectMenu(page);
  await page.getByLabel("プロジェクト", { exact: true }).fill("phase TAS");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await saved;
  await page.reload();

  const restoredInputs = page.locator(".nav-log-table").getByLabel(/手動TAS$/);
  await expect(restoredInputs.nth(0)).toHaveValue("130");
  await expect(restoredInputs.nth(1)).toHaveValue("140");
  const restored = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    return await response.json() as WebState;
  });
  expect(restored.project?.sections[0]?.manual_tas_kt_by_phase).toEqual({
    CLIMB: 130,
    CRUISE: 140,
  });
  await page.locator(".nav-log-table").screenshot({
    path: "/tmp/autonavlog-phase-tas-reload.png",
  });
});

test("stale destination pattern response cannot overwrite a loaded project or duplicate on rerender", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await calculateNavLog(page);

  const currentState = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error(`state request failed: `);
    return await response.json() as WebState;
  });
  if (!currentState.project) throw new Error("calculated project is missing");
  const arrivalPlan = currentState.project.metadata.ui_state?.arrival_plan;
  if (!arrivalPlan) throw new Error("arrival plan is missing");
  const replacementProjectId = "loaded-rjfk-project";
  const replacementState: WebState = {
    ...currentState,
    savedProjects: [
      ...currentState.savedProjects,
      {
        id: replacementProjectId,
        kind: "SAVED",
        name: "RJFK replacement",
        status: "DRAFT",
        revision: 1,
        updatedAt: "2099-08-10T00:00:00+00:00",
      },
    ],
    project: {
      ...currentState.project,
      id: replacementProjectId,
      name: "RJFK replacement",
      destination_airport_id: "RJFK",
      route_nodes: currentState.project.route_nodes.map((node, index, nodes) => (
        index === nodes.length - 1 ? { ...node, name: "RJFK" } : node
      )),
      sections: currentState.project.sections.map((section) => (
        section.phase === "VISUAL_ARRIVAL"
          ? { ...section, planned_altitude_ft_msl: 2400 }
          : section
      )),
      metadata: {
        ...currentState.project.metadata,
        ui_state: {
          ...currentState.project.metadata.ui_state,
          arrival_plan: {
            ...arrivalPlan,
            selected_pattern_altitude_ft_msl: 1900,
            selected_pattern_altitude_source: "AUTOMATIC",
            altitude_mode: "STANDARD_DISTANCE_RULE",
            manual_vrep_altitude_ft_msl: null,
            manual_override_reason: null,
          },
        },
      },
    },
    outcome: null,
    destinationWind: null,
    readiness: {
      ...currentState.readiness,
      calculationIsCurrent: false,
    },
  };
  await page.route("**/api/application-session", async (route) => {
    const bootstrap = await (await route.fetch()).json();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...bootstrap, state: { ...currentState, savedProjects: replacementState.savedProjects } }),
    });
  }, { times: 1 });
  await page.reload();

  await page.route("**/api/project", async (route) => {
    if (route.request().method() !== "PUT") {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    const updated = await response.json() as WebState;
    await route.fulfill({
      response,
      contentType: "application/json",
      body: JSON.stringify({
        ...updated,
        savedProjects: replacementState.savedProjects,
      }),
    });
  }, { times: 1 });

  let releaseFirstResponse = () => {};
  let markFirstResponseReady = () => {};
  const firstResponseReady = new Promise<void>((resolve) => {
    markFirstResponseReady = resolve;
  });
  const firstResponseReleased = new Promise<void>((resolve) => {
    releaseFirstResponse = resolve;
  });
  const recalculationBodies: Array<Record<string, unknown>> = [];
  await page.route("**/api/project/recalculate", async (route) => {
    recalculationBodies.push(route.request().postDataJSON() as Record<string, unknown>);
    if (recalculationBodies.length === 1) {
      const response = await route.fetch();
      markFirstResponseReady();
      await firstResponseReleased;
      await route.fulfill({ response });
      return;
    }
    await route.continue();
  });

  const patternAltitude = page.getByLabel("今回採用する場周経路高度");
  await patternAltitude.fill("1400");
  await firstResponseReady;
  await page.getByLabel("FUEL gal").fill("89");
  await page.waitForTimeout(700);
  expect(recalculationBodies).toHaveLength(1);

  await page.route("**/api/projects/load", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(replacementState),
    });
  }, { times: 1 });
  await openProjectMenu(page);
  await page.locator(`[data-project-open="${replacementProjectId}"]`).click();
  // Loading drains the in-flight recalculation before requesting the saved project.
  await expect(patternAltitude).toHaveValue("1400");
  releaseFirstResponse();
  await expect(patternAltitude).toHaveValue("1900");
  await expect(routeEndpoint(page, "TO")).toHaveText(/RJFK/);
  await page.waitForTimeout(900);
  await expect(patternAltitude).toHaveValue("1900");
  await expect(routeEndpoint(page, "TO")).toHaveText(/RJFK/);
  expect(recalculationBodies).toHaveLength(1);
});

test("mobile numeric inputs allow clear then re-entry and TGL is sent as a number", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  await importKmlCandidate(page);
  await confirmImportedDraft(page);

  const fuel = page.getByLabel("FUEL gal");
  await expect(fuel).toHaveValue("90");
  await fuel.fill("");
  await expect(fuel).toHaveValue("");
  await fuel.fill("77.5");
  await expect(fuel).toHaveValue("77.5");

  const tgl = page.getByLabel("TGL");
  await expect(tgl).toHaveValue("0");
  await tgl.fill("");
  await expect(tgl).toHaveValue("");

  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("TGLは0～20の整数で入力してください。")).toBeVisible();

  const updateRequest = page.waitForRequest((request) =>
    request.url().endsWith("/api/project") && request.method() === "PUT"
      && request.postDataJSON().tgl_count === 3);
  await tgl.fill("3");
  await expect(tgl).toHaveValue("3");
  const payload = (await updateRequest).postDataJSON() as Record<string, unknown>;
  expect(payload.tgl_count).toBe(3);
});

test("mobile route confirmation follows the map without scrolling back", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await importKmlCandidate(page);

  const map = page.locator("#route-map-frame");
  const confirmation = page.locator(".map-route-controls");
  const routeList = page.getByRole("list", { name: "経路リスト" });
  const confirm = page.getByRole("button", { name: "経路を確定" });
  const mapBox = await map.boundingBox();
  const confirmationBox = await confirmation.boundingBox();
  const routeListBox = await routeList.boundingBox();
  const confirmBox = await confirm.boundingBox();
  if (!mapBox || !confirmationBox || !routeListBox || !confirmBox) {
    throw new Error("Map confirmation layout is missing");
  }
  expect(confirmationBox.y).toBeGreaterThanOrEqual(mapBox.y + mapBox.height - 1);
  expect(routeListBox.y).toBeLessThan(confirmBox.y);
  await expect(page.getByRole("separator", { name: "地図の高さを調整" })).toBeVisible();

  await expect(page.getByLabel("地図とKML記載順を確認しました")).toHaveCount(0);
  await confirm.click();
  await expect(confirmation).toBeHidden();
  await expect(page.getByRole("heading", { name: "チェックポイント" })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
});

test("route-node inline rename reprojects the current table, map, and NAV LOG", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const calculationRequests: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("request", (request) => {
    if (request.url().includes("/api/calculation")) calculationRequests.push(request.url());
  });
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.goto("/");
  await calculateNavLog(page);
  calculationRequests.length = 0;

  const before = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error(`state request failed: ${response.status}`);
    return await response.json() as WebState;
  });
  const vrep = before.project?.route_nodes.find(
    (node) => node.role === "VISUAL_REPORTING_POINT",
  );
  if (vrep === undefined || before.outcome === null) {
    throw new Error("Calculated VREP route node is missing");
  }
  const routeRow = page.locator(".timeline-stop[data-node-role=VISUAL_REPORTING_POINT]");
  const nameInput = routeRow.locator(".route-name-editor input");

  await routeRow.getByRole("button", { name: "編集" }).click();
  await nameInput.fill("取り消す名称");
  await nameInput.press("Escape");
  await expect(nameInput).toHaveCount(0);
  await expect(routeRow.locator("strong")).toHaveText(vrep.name);

  await routeRow.getByRole("button", { name: "編集" }).click();
  await nameInput.fill("   ");
  await nameInput.press("Enter");
  await expect(routeRow.getByText("名称を入力してください。", { exact: true })).toBeVisible();
  await routeRow.getByRole("button", { name: "取消" }).click();

  let releaseRename = () => {};
  const renameHeld = new Promise<void>((resolve) => {
    releaseRename = resolve;
  });
  await page.route("**/api/project/route-nodes/*/name", async (route) => {
    await renameHeld;
    await route.continue();
  }, { times: 1 });
  await routeRow.getByRole("button", { name: "編集" }).click();
  const renamedName = "訓練 / VREP";
  const response = page.waitForResponse(
    (item) => item.request().method() === "PUT"
      && item.url().includes(`/api/project/route-nodes/${vrep.id}/name`),
  );
  await nameInput.fill(renamedName);
  await nameInput.press("Enter");
  await expect(nameInput).toBeDisabled();
  await expect(routeRow.getByRole("button", { name: "保存中" })).toBeDisabled();
  await expect(routeRow.getByRole("button", { name: "取消" })).toBeDisabled();
  releaseRename();
  expect((await response).ok()).toBe(true);
  await expect(routeRow.locator("strong")).toHaveText(renamedName);

  const renamed = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error(`state request failed: ${response.status}`);
    return await response.json() as WebState;
  });
  if (renamed.outcome === null) throw new Error("renamed outcome is missing");
  const withoutLabels = (outcome: NonNullable<WebState["outcome"]>) => {
    const copy = structuredClone(outcome);
    for (const section of copy.sections) {
      delete section.from_name;
      delete section.to_name;
    }
    for (const row of copy.display_rows) {
      delete row.from_name;
      delete row.to_name;
    }
    return copy;
  };
  expect(withoutLabels(renamed.outcome)).toEqual(withoutLabels(before.outcome));
  expect(renamed.readiness.calculationIsCurrent).toBe(true);
  expect(calculationRequests).toEqual([]);
  await expect(
    page.locator("#route-map-frame .leaflet-tooltip").filter({
      hasText: `${renamedName} (VREP)`,
    }),
  ).toBeVisible();
  const navLogLabels = renamed.outcome.display_rows
    .filter((row) => row.to_node_id === vrep.id)
    .map((row) => row.to_name)
    .filter((name) => name === renamedName || name.startsWith(`${renamedName} / `));
  expect(navLogLabels.length).toBeGreaterThan(0);
  for (const label of navLogLabels) {
    await expect(
      page.locator(".nav-log-table .route-to-cell", { hasText: label }).first(),
    ).toHaveText(label);
  }

  for (const width of [390, 1100, 1440] as const) {
    await page.setViewportSize({ width, height: 900 });
    const [map, pane, navLog] = await Promise.all([
      page.locator(".map-frame").boundingBox(), page.locator(".planning-pane").boundingBox(),
      page.getByLabel("計算済みNAV LOG").boundingBox(),
    ]);
    if(!map || !pane || !navLog) throw new Error(`Route-name workflow layout is missing at ${width}px`);
    if(width<=700) await expectMobileMapBeforePane(page);
    else {expect(pane.x).toBeGreaterThanOrEqual(map.x+map.width-1);expect(Math.abs(pane.y-map.y)).toBeLessThanOrEqual(1);}
    expect(navLog.y).toBeGreaterThanOrEqual(Math.max(map.y+map.height,pane.y+pane.height)-1);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(1);
  }
  await page.screenshot({ path: "/tmp/autonavlog-route-node-rename.png", fullPage: false });
  expect(pageErrors).toEqual([]);
  expect(
    consoleErrors.filter((message) => !message.includes("401 (Unauthorized)")),
  ).toEqual([]);
});

test("cruise boundary cards separate calculation conditions from interpolation corners", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await calculateNavLog(page);

  const currentState = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    return await response.json() as WebState;
  });
  const boundaryIssues = [1, 2, 3].map((zoneOrdinal) => ({
    code: "CRUISE_PRESSURE_ALTITUDE_TABLE_BOUNDARY_USED",
    severity: "WARNING" as const,
    message: "気圧高度が巡航性能表の範囲外のため、最寄りの表端高度を採用しました。",
    sectionId: null,
    segmentSequence: zoneOrdinal - 1,
    acknowledgementRequired: true,
    ackKey: `boundary-ack-${zoneOrdinal}`,
    acknowledged: false,
    action: "採用した表端高度と65% PWRの解決値を確認してください。",
    calculationCondition: {
      pressureAltitudeFt: 3_000,
      isaDeviationC: 0,
    },
    selectedCondition: {
      pressureAltitudeFt: 4_000,
      isaDeviationC: 0,
      powerPercentByCorner: [
        {
          pressureAltitudeFt: 4_000,
          isaDeviationC: 0,
          powerPercent: 65,
        },
      ],
    },
    boundaryProvenance: [
      {
        axis: "PRESSURE_ALTITUDE_FT" as const,
        requestedValue: 3_000,
        availableMin: 4_000,
        availableMax: 14_000,
        adoptedValue: 4_000,
        pressureAltitudeFt: null,
        isaDeviationC: null,
        sourcePages: ["5-32"],
        supportingLowerValue: null,
        supportingUpperValue: null,
        supportingFraction: null,
        extrapolated: false,
      },
      {
        axis: "POWER_PERCENT" as const,
        requestedValue: 65,
        availableMin: 45 + zoneOrdinal,
        availableMax: 64,
        adoptedValue: 65,
        pressureAltitudeFt: 12_000 + zoneOrdinal * 1_000,
        isaDeviationC: zoneOrdinal === 2 ? 0 : 30,
        sourcePages: ["5-33"],
        supportingLowerValue: 61,
        supportingUpperValue: 64,
        supportingFraction: 4 / 3,
        extrapolated: true,
      },
    ],
    location: {
      fromName: "TP1",
      toName: "RJFO",
      phase: "CRUISE",
      zoneOrdinal,
      zoneCount: 3,
      zoneFromName: `ZONE-${zoneOrdinal}-FROM`,
      zoneToName: `ZONE-${zoneOrdinal}-TO`,
    },
  }));
  let boundaryState: WebState = {
    ...currentState,
    readiness: {
      ...currentState.readiness,
      issues: boundaryIssues,
      calculationIsCurrent: true,
    },
  };
  await page.route("**/api/application-session", async (route) => {
    const bootstrap = await (await route.fetch()).json();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...bootstrap, state: boundaryState }),
    });
  }, { times: 1 });
  await page.route("**/api/acknowledgements/**", async (route) => {
    const ackKey = decodeURIComponent(route.request().url().split("/").pop() ?? "");
    boundaryState = {
      ...boundaryState,
      readiness: {
        ...boundaryState.readiness,
        issues: boundaryState.readiness.issues.map((issue) => (
          issue.ackKey === ackKey ? { ...issue, acknowledged: true } : issue
        )),
      },
    };
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(boundaryState),
    });
  });
  await page.reload();

  await page.locator(".readiness-toggle").click();
  const cards = page.locator(".issue-item[data-issue-code=CRUISE_PRESSURE_ALTITUDE_TABLE_BOUNDARY_USED]");
  await expect(cards).toHaveCount(3);
  await expect(page.locator(".boundary-provenance")).toHaveCount(3);
  for (const zoneOrdinal of [1, 2, 3]) {
    const card = cards.nth(zoneOrdinal - 1);
    await expect(card).toContainText(`TP1 → RJFO · 巡航 Zone ${zoneOrdinal}/3`);
    await expect(card).toContainText(`ZONE-${zoneOrdinal}-FROM → ZONE-${zoneOrdinal}-TO`);
    await expect(card).toContainText("計算条件");
    await expect(card).toContainText("採用した表の条件");
    await expect(card).toContainText("気圧高度（PA）の境界値");
    await expect(card).toContainText("補間に使用した境界値");
    await expect(card).toContainText("要求値");
    await expect(card).toContainText("収録範囲");
    await expect(card).toContainText("外挿根拠のPWR");
    await expect(card).toContainText("線形外挿");
    await expect(card).toContainText("採用値");
  }

  await cards.first().getByRole("checkbox").click();
  await expect(cards.first().getByRole("checkbox")).toBeChecked();
  await expect(cards.nth(1).getByRole("checkbox")).not.toBeChecked();
  await expect(cards.nth(2).getByRole("checkbox")).not.toBeChecked();

  for (const width of [1100, 1440] as const) {
    await page.setViewportSize({ width, height: 900 });
    const [input, route, status, navLog] = await Promise.all([
      page.locator(".input-rail").boundingBox(),
      page.locator(".route-workspace").boundingBox(),
      page.locator(".status-rail").boundingBox(),
      page.getByLabel("計算済みNAV LOG").boundingBox(),
    ]);
    if (!input || !route || !status || !navLog) {
      throw new Error(`Boundary workflow regions are missing at ${width}px`);
    }
    const map = (await page.locator(".map-frame").boundingBox())!;
    const pane = (await page.locator(".planning-pane").boundingBox())!;
    expect(pane.x).toBeGreaterThanOrEqual(map.x + map.width - 1);
    expect(Math.abs(map.y - pane.y)).toBeLessThanOrEqual(1);
    expect(navLog.y).toBeGreaterThanOrEqual(Math.max(map.y + map.height, pane.y + pane.height) - 1);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(1);
  }
});

test("responsive workflow keeps a one-way order at intermediate width", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.goto("/");
  await expect(page).toHaveTitle(/NavMate/);
  await expect(page.locator("body")).not.toBeEmpty();
  await expect(
    page.locator("[data-nextjs-dialog], .vite-error-overlay, #webpack-dev-server-client-overlay"),
  ).toHaveCount(0);
  await calculateNavLog(page);
  await reloadWithCurrentRjfmGuidance(page);

  const input = page.locator(".planning-pane");
  const route = page.locator(".map-frame");
  const status = page.locator(".status-rail");
  const navLog = page.locator(".nav-log-scroll");
  const guidance = page.locator(".rjfm-guidance");
  const intermediate = await Promise.all([
    input.boundingBox(),
    route.boundingBox(),
    status.boundingBox(),
    navLog.boundingBox(),
    guidance.boundingBox(),
  ]);
  if (intermediate.some((box) => box === null)) {
    throw new Error("Intermediate workflow regions are missing");
  }
  expect(intermediate[0]!.x).toBeGreaterThanOrEqual(intermediate[1]!.x + intermediate[1]!.width - 1);
  expect(Math.abs(intermediate[0]!.y - intermediate[1]!.y)).toBeLessThanOrEqual(1);
  expect(intermediate[3]!.y).toBeGreaterThanOrEqual(Math.max(intermediate[0]!.y + intermediate[0]!.height, intermediate[1]!.y + intermediate[1]!.height) - 1);
  expect(intermediate[4]!.y).toBeGreaterThanOrEqual(intermediate[3]!.y + intermediate[3]!.height - 1);
  await expect(page.locator('.flight-plan-section input:is([aria-label="FROM"], [aria-label="TO"])')).toHaveCount(0);
  const date = page.locator('.flight-plan-section input[type="date"]');
  const time = page.getByLabel("ETD JST", { exact: true });
  const intermediateSchedule = await Promise.all([date.boundingBox(), time.boundingBox()]);
  if (intermediateSchedule.some((box) => box === null)) {
    throw new Error("Intermediate DATE/ETD fields are missing");
  }
  expect(intermediateSchedule[1]!.x).toBeGreaterThanOrEqual(
    intermediateSchedule[0]!.x + intermediateSchedule[0]!.width - 1,
  );
  expect(Math.abs(intermediateSchedule[0]!.y - intermediateSchedule[1]!.y)).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 1440, height: 900 });
  const wide = await Promise.all([
    input.boundingBox(),
    route.boundingBox(),
    status.boundingBox(),
  ]);
  if (wide.some((box) => box === null)) {
    throw new Error("Wide workflow regions are missing");
  }
  expect(wide[0]!.x).toBeGreaterThanOrEqual(wide[1]!.x + wide[1]!.width - 1);
  expect(Math.abs(wide[0]!.y - wide[1]!.y)).toBeLessThanOrEqual(1);
  const wideSchedule = await Promise.all([date.boundingBox(), time.boundingBox()]);
  if (wideSchedule.some((box) => box === null)) {
    throw new Error("Wide DATE/ETD fields are missing");
  }
  expect(wideSchedule[1]!.x).toBeGreaterThanOrEqual(wideSchedule[0]!.x + wideSchedule[0]!.width - 1);
  expect(wideSchedule[0]!.x + wideSchedule[0]!.width).toBeLessThanOrEqual(
    wide[0]!.x + wide[0]!.width,
  );
  expect(wideSchedule[1]!.x + wideSchedule[1]!.width).toBeLessThanOrEqual(
    wide[0]!.x + wide[0]!.width,
  );
  await page.setViewportSize({ width: 390, height: 844 });
  const mobile = await Promise.all([
    input.boundingBox(),
    route.boundingBox(),
    status.boundingBox(),
    navLog.boundingBox(),
    guidance.boundingBox(),
  ]);
  if (mobile.some((box) => box === null)) {
    throw new Error("Mobile workflow regions are missing");
  }
  await expectMobileMapBeforePane(page);
  expect(mobile[3]!.y).toBeGreaterThanOrEqual(mobile[0]!.y + mobile[0]!.height - 1);
  expect(mobile[4]!.y).toBeGreaterThanOrEqual(mobile[3]!.y + mobile[3]!.height - 1);
  const mobileOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(mobileOverflow).toBeLessThanOrEqual(1);
  expect(pageErrors).toEqual([]);
});

test("compact calculation bar preserves saved inputs, fingerprint and FTD run ID", async ({ page }) => {
  await page.goto("/");
  await enterImportWorkflow(page);
  const readState = () => page.evaluate(async () => {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error("state read failed");
    return await response.json() as WebState;
  });
  const runtime = (await readState()).runtime;
  await calculateNavLog(page, { ftd: true });
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
  const before = await readState();
  const calculation = before.workingRecovery?.last_calculation as { calculation_fingerprint: string };
  expect(calculation.calculation_fingerprint).toMatch(/^[0-9a-f]{64}$/);
  expect(before.outcome?.selected_forecast_run_id).toBe("ftd-fixed-v1");
  expect(before.readiness.calculationIsCurrent).toBe(true);
  const writes: string[] = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname.startsWith("/api/") && request.method() !== "GET") {
      writes.push(request.url());
    }
  });
  const bar = page.locator(".status-rail");
  for (const width of [390, 1100, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(bar.locator(".orange-outline")).toBeEnabled();
    await expect(bar).not.toContainText("FTD固定気象");
    await expect(bar).not.toContainText(runtime.referenceRevision);
    if (runtime.performanceRevision) await expect(bar).not.toContainText(runtime.performanceRevision);
    await expect(bar).not.toContainText("ftd-fixed-v1");
    await expect(page.locator(".nav-log-heading")).not.toContainText("ftd-fixed-v1");
    await expect(page.getByText("到着区間の計算はCALMです。", { exact: true })).toHaveCount(0);
    const after = await readState();
    expect(after.project).toEqual(before.project);
    expect(after.outcome).toEqual(before.outcome);
    expect(after.workingRecovery?.last_calculation).toEqual(before.workingRecovery?.last_calculation);
    expect(after.readiness.calculationIsCurrent).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  }
  expect(writes).toEqual([]);
  await page.reload();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  await expect(bar.locator(".orange-outline")).toBeEnabled();
  const restored = await readState();
  expect(restored.project).toEqual(before.project);
  expect(restored.outcome).toEqual(before.outcome);
  expect(restored.workingRecovery?.last_calculation).toEqual(before.workingRecovery?.last_calculation);
});

test("RJFM inbound guidance remains below NAV LOG at intermediate and wide widths", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await calculateNavLog(page);
  const state = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    return await response.json() as WebState;
  });
  if (!state.outcome) throw new Error("calculated outcome is missing");
  const inboundState: WebState = {
    ...state,
    outcome: {
      ...state.outcome,
      rjfm_inbound_guidance: {
        status: "AVAILABLE",
        reason_code: null,
        message: "UMK通過後の合成経路延長案内です。",
        generated_against_fingerprint: "a".repeat(64),
        reference_revision: "synthetic-primary-v1",
        reference_content_fingerprint: "b".repeat(64),
        raw_turn_point: { latitude_deg: 32.0, longitude_deg: 131.0 },
        rounded_turn_point: { latitude_deg: 32.01, longitude_deg: 131.01 },
        bearing_magnetic_deg: 270.0,
        actual_bearing_magnetic_deg: 270.1,
        raw_extra_distance_nm: 5.1,
        extra_distance_nm: 5.5,
        raw_predicted_ete_min: 8.2,
        predicted_ete_min: 8.4,
        raw_dme_nm: 12.2,
        rounded_dme_nm: 12.5,
        raw_turn_altitude_ft_msl: 3200.0,
        rounded_turn_altitude_ft_msl: 3190.0,
        raw_minimum_boundary_clearance_nm: 1.2,
        minimum_boundary_clearance_nm: 1.1,
      },
    },
  };
  await page.route("**/api/application-session", async (route) => {
    const bootstrap = await (await route.fetch()).json();
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...bootstrap, state: inboundState }) });
  }, { times: 1 });
  await page.reload();
  const navLog = page.getByLabel("計算済みNAV LOG");
  const guidance = page.getByLabel("RJFM帰路の経路延長案内");
  await expect(guidance).toContainText("この案内は警告のみです。NAV LOGの物理経路・距離・針路は変更されません。");
  await expect(guidance.getByTestId("rjfm-inbound-guidance-diagnostics")).toContainText("12.5 NM");
  for (const width of [1100, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    const regions = await Promise.all([
      page.locator(".map-frame").boundingBox(), page.locator(".planning-pane").boundingBox(),
      page.locator(".route-workspace").boundingBox(), navLog.boundingBox(), guidance.boundingBox(),
    ]);
    if (regions.some(box => box === null)) throw new Error("inbound workflow regions are missing");
    const [map, planning, workspace, nav, guide] = regions.map(box => box!);
    expect(map.x + map.width).toBeLessThanOrEqual(planning.x + 1);
    expect(Math.abs(map.y - planning.y)).toBeLessThan(2);
    expect(nav.y).toBeGreaterThanOrEqual(workspace.y + workspace.height - 1);
    expect(guide.y).toBeGreaterThanOrEqual(nav.y + nav.height - 1);
  }

  const staleState: WebState = {
    ...inboundState,
    readiness: { ...inboundState.readiness, calculationIsCurrent: false },
  };
  await page.route("**/api/application-session", async (route) => {
    const bootstrap = await (await route.fetch()).json();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...bootstrap, state: staleState }),
    });
  }, { times: 1 });
  await page.reload();
  await expect(guidance).toHaveCount(0);
});

test("RJFM to UMK and UMK to OMARU inputs are fixed while OMARU outgoing stays editable", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Google Earth からペースト" }).click();
  const dialog = page.getByRole("dialog", { name: "KML/XMLを貼り付け" });
  await dialog.getByRole("textbox").fill(rjfmPhysicalUmkOmaruKml);
  await dialog.getByRole("button", { name: "貼付KMLを読み込む" }).click();
  await expect(dialog).toBeHidden();
  await confirmImportedDraft(page);

  const rows = page.locator(".timeline-leg");
  await expect(page.locator(".route-table th", { hasText: "ROLE" })).toHaveCount(0);
  const departure = rows.nth(0);
  const umk = rows.nth(1);
  const omaru = rows.nth(2);
  await expect(departure.locator(".fixed-altitude-control")).toContainText(
    "UMK 5,500 ft HIT",
  );
  await expect(departure.locator(".fixed-phase")).toHaveText("上昇（固定）");
  await expect(umk.locator(".fixed-altitude-control")).toContainText(
    "UMK→OMARUの巡航高度",
  );
  await expect(umk.locator(".fixed-phase")).toHaveText("巡航（固定）");
  await expect(departure.locator(".table-number-input, .table-select")).toHaveCount(0);
  await expect(umk.locator(".table-number-input, .table-select")).toHaveCount(0);
  await expect(omaru.locator(".table-number-input")).toBeVisible();
  await expect(omaru.getByLabel(/出発LegのPhase/)).toBeVisible();
});

test("RJFM departure guidance renders route overlays and runway diagnostics", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await calculateNavLog(page);
  const guidanceState = await reloadWithCurrentRjfmGuidance(page);

  const guidance = page.getByRole("region", { name: "RJFM北方面出発ガイダンス" });
  await expect(guidance).toBeVisible();
  await expect(guidance.getByRole("heading", {
    name: "Newta CENTER Route 出発ガイダンス",
  })).toBeVisible();
  const runway09 = guidance.getByRole("article", { name: "RWY 09 候補 成立" });
  const runway27 = guidance.getByRole("article", { name: "RWY 27 候補 不成立" });
  const orderedCards = guidance.locator(".rjfm-candidate");
  await expect(orderedCards.nth(0)).toHaveAttribute("aria-label", /RWY 27/);
  await expect(orderedCards.nth(1)).toHaveAttribute("aria-label", /RWY 09/);
  const runway27WideBox = await runway27.boundingBox();
  const runway09WideBox = await runway09.boundingBox();
  if (!runway27WideBox || !runway09WideBox) {
    throw new Error("Wide runway guidance cards are missing");
  }
  expect(runway27WideBox.x + runway27WideBox.width).toBeLessThanOrEqual(
    runway09WideBox.x + 1,
  );
  await expect(runway09.locator(".rjfm-candidate-metrics dt")).toHaveText([
    "旋回開始高度",
    "旋回開始 MZE DME",
    "NAV LOG直線Legとの差",
  ]);
  await expect(runway09).not.toContainText("92.4°");
  await expect(runway27).not.toContainText("188.1°");
  await expect(runway09).toContainText("LOSS +1.0 min");
  await expect(runway09).toContainText("3.8 DME");
  await expect(runway09).not.toContainText("4 DME未満");
  await expect(runway09).not.toContainText("非ブロッキング注意");
  await expect(runway27).toContainText("GAIN −0.5 min");
  await expect(guidance).toContainText(
    "固定20°バンクを基本とし、必要時は最大半径調整モデルを想定します。",
  );
  await expect(guidance).toContainText(
    "候補経路のUMK到達時間から、NAV LOG主経路のRJFM→UMK/RCA直線距離を",
  );
  await expect(guidance).toContainText(
    "CLIMB GSで飛行した基準時間を差し引いた値です。LOSSは基準より長く、",
  );
  for (const removedLabel of [
    "旋回モデル",
    "MZE位置",
    "到達条件",
    "全周旋回後ドリフト",
    "制約判定",
    "解の残差",
  ]) {
    await expect(
      guidance.locator(".rjfm-candidate").getByText(removedLabel, { exact: true }),
    ).toHaveCount(0);
  }
  await expect(guidance.locator(".rjfm-constraint-list, .rjfm-residuals")).toHaveCount(0);
  await expect(guidance).toContainText("訓練飛行実施要領");
  await expect(guidance).toContainText("2024-05-01");
  await expect(guidance).toContainText("ATC指示と実機の飛行を優先");
  const navLogScrollBox = await page.locator(".nav-log-scroll").boundingBox();
  const guidanceBox = await guidance.boundingBox();
  if (!navLogScrollBox || !guidanceBox) {
    throw new Error("NAV LOG guidance placement cannot be measured");
  }
  expect(guidanceBox.y).toBeGreaterThanOrEqual(
    navLogScrollBox.y + navLogScrollBox.height - 1,
  );

  const legend = page.getByRole("group", { name: "RJFMガイダンス凡例" });
  await expect(legend).toHaveCSS("pointer-events", "none");
  await expect(legend).toContainText("PCA（地理院地図）：700FT–2700FT");
  await expect(legend).not.toContainText("中心除外 9 km");
  await expect(legend).not.toContainText("民間訓練試験空域 KS4（GSI）");
  await expect(legend).not.toContainText("区画を表示");
  await expect(page.locator(".rjfm-airspace-note")).toHaveCount(0);
  const attribution = page.locator(".leaflet-control-attribution");
  const airspaceCredit = attribution.locator(".rjfm-airspace-credit");
  await expect(airspaceCredit).toHaveText("国土交通省・国土地理院データを加工");
  await expect(airspaceCredit).toHaveCount(1);
  await expect(airspaceCredit.getByRole("link", { name: "国土交通省", exact: true })).toHaveAttribute(
    "href",
    "https://www.mlit.go.jp/koku/koku_tk10_000004.html",
  );
  await expect(airspaceCredit.getByRole("link", { name: "国土地理院", exact: true })).toHaveAttribute(
    "href",
    /kokuarea_minkankunren$/,
  );
  await expect(legend).toContainText("Newta CENTER");
  await expect(legend).toContainText("RWY 09 成立");
  await expect(legend).toContainText("RWY 27 不成立");
  await expect(page.locator(".rjfm-center-route")).toHaveAttribute("stroke-dasharray", "8 6");
  await expect(page.locator(".rjfm-guidance-path.is-rwy-09")).toHaveAttribute(
    "stroke",
    "#2368a2",
  );
  await expect(page.locator(".rjfm-guidance-path.is-warning")).toHaveCount(0);
  await expect(page.locator(".rjfm-guidance-path.is-invalid")).toHaveAttribute(
    "stroke",
    "#b42318",
  );
  await expect(page.locator(".rjfm-center-marker")).toHaveCount(3);
  await expect(page.locator(".rjfm-pca-boundary")).toHaveCount(1);
  await expect(page.locator(".rjfm-pca-boundary")).toHaveAttribute("stroke", "#a45b13");
  await page.locator(".rjfm-pca-boundary").dispatchEvent("mouseover");
  await expect(page.getByRole("tooltip").filter({ hasText: "宮崎特別管制区（PCA）" })).toContainText("高度範囲（地理院地図） 700FT–2700FT");
  await expect(page.getByRole("tooltip").filter({ hasText: "宮崎特別管制区（PCA）" })).toContainText("運用判定 656–2,700 ft MSL（利用者承認値）");
  await page.locator(".rjfm-pca-boundary").dispatchEvent("mouseout");
  await expect(page.locator(".rjfm-pca-exclusion")).toHaveCount(0);
  await expect(page.locator(".rjfm-training-airspace")).toHaveCount(12);
  await expect(page.locator(".rjfm-training-airspace-boundary")).toHaveCount(19);
  const trainingPolygonStyles = await page.locator(".rjfm-training-airspace").evaluateAll(
    (paths) => paths.map((path) => path.getAttribute("stroke")),
  );
  expect(trainingPolygonStyles).toEqual(Array.from({ length: 12 }, () => "none"));
  const trainingBoundaryStyles = await page.locator(
    ".rjfm-training-airspace-boundary",
  ).evaluateAll((paths) => paths.map((path) => ({
    stroke: path.getAttribute("stroke"),
    width: path.getAttribute("stroke-width"),
  })));
  expect(trainingBoundaryStyles).toEqual(Array.from({ length: 19 }, () => ({
    stroke: "#315caa",
    width: "2",
  })));

  for (const width of [390, 1100, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(attribution).toHaveCSS("font-size", "9px");
    await expect(attribution.getByRole("link", { name: "OpenStreetMap", exact: true }))
      .toHaveAttribute("href", "https://www.openstreetmap.org/copyright");
    const bounds = await attribution.evaluate(element => {
      const credit = element.getBoundingClientRect();
      const map = element.closest(".route-map")!.getBoundingClientRect();
      return { left: credit.left - map.left, right: map.right - credit.right,
        bottom: map.bottom - credit.bottom, overflow: element.scrollWidth - element.clientWidth };
    });
    expect(bounds.left).toBeGreaterThanOrEqual(0);
    expect(bounds.right).toBeGreaterThanOrEqual(0);
    expect(bounds.bottom).toBeGreaterThanOrEqual(0);
    expect(bounds.overflow).toBeLessThanOrEqual(1);
    await expect.poll(async () => {
      const creditBox = await attribution.boundingBox();
      const legendBox = await legend.boundingBox();
      return creditBox!.y - (legendBox!.y + legendBox!.height);
    }).toBeGreaterThanOrEqual(0);
    const outline = page.locator(".rjfm-pca-boundary");
    const beforeZoom = await outline.getAttribute("d");
    await page.locator(".leaflet-control-zoom-in").click();
    await expect(outline).not.toHaveAttribute("d", beforeZoom!);
    await page.locator(".leaflet-control-zoom-out").click();
    await expect(airspaceCredit).toHaveText("国土交通省・国土地理院データを加工");
    await page.locator(".map-frame").screenshot({ path: test.info().outputPath(`credits-${width}.png`) });
  }

  await page.setViewportSize({ width: 1100, height: 900 });
  await expect(legend).toBeVisible();
  await expect(page.locator(".rjfm-training-airspace")).toHaveCount(12);
  await expect(page.locator(".rjfm-training-airspace-boundary")).toHaveCount(19);
  await expect(airspaceCredit).toHaveCount(1);

  await page.setViewportSize({ width: 390, height: 844 });
  const runway09Box = await runway09.boundingBox();
  const runway27Box = await runway27.boundingBox();
  if (!runway09Box || !runway27Box) throw new Error("runway guidance cards are missing");
  expect(runway09Box.y).toBeGreaterThan(runway27Box.y + runway27Box.height - 1);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  expect(pageErrors).toEqual([]);

  await page.getByLabel("FUEL gal").fill("77");
  await expect(guidance).toHaveCount(0);
  await expect(legend).toBeVisible();
  await expect(legend).toContainText("PCA（地理院地図）：700FT–2700FT");
  await expect(legend).not.toContainText("民間訓練試験空域 KS4（GSI）");
  await expect(legend).not.toContainText("Newta CENTER");
  await expect(legend).not.toContainText("RWY 09");
  await expect(page.locator(".rjfm-guidance-path")).toHaveCount(0);
  await expect(page.locator(".rjfm-center-route")).toHaveCount(0);
  await expect(page.locator(".rjfm-center-marker")).toHaveCount(0);
  await expect(page.locator(".rjfm-pca-boundary")).toHaveCount(1);
  await expect(page.locator(".rjfm-pca-exclusion")).toHaveCount(0);
  await expect(page.locator(".rjfm-training-airspace")).toHaveCount(12);
  await expect(page.locator(".rjfm-training-airspace-boundary")).toHaveCount(19);

  guidanceState.readiness.calculationIsCurrent = false;
  await page.route("**/api/application-session", async (route) => {
    const bootstrap = await (await route.fetch()).json();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...bootstrap, state: guidanceState }),
    });
  }, { times: 1 });
  await page.reload();
  await expect(page.getByRole("region", {
    name: "RJFM北方面出発ガイダンス",
  })).toHaveCount(0);
  await expect(legend).toBeVisible();
  await expect(legend).toContainText("PCA（地理院地図）：700FT–2700FT");
  await expect(legend).not.toContainText("民間訓練試験空域 KS4（GSI）");
  await expect(legend).not.toContainText("Newta CENTER");
  await expect(page.locator(".rjfm-guidance-path")).toHaveCount(0);
  await expect(page.locator(".rjfm-center-route")).toHaveCount(0);
  await expect(page.locator(".rjfm-center-marker")).toHaveCount(0);
  await expect(page.locator(".rjfm-pca-boundary")).toHaveCount(1);
  await expect(page.locator(".rjfm-pca-exclusion")).toHaveCount(0);
  await expect(page.locator(".rjfm-training-airspace")).toHaveCount(12);
  await expect(page.locator(".rjfm-training-airspace-boundary")).toHaveCount(19);

  guidanceState.readiness.calculationIsCurrent = true;
  await page.evaluate(() => {
    const key = "autonavlog.working-session.v1";
    const session = JSON.parse(sessionStorage.getItem(key)!);
    session.calculationInputsAreLocallyCurrent = true;
    sessionStorage.setItem(key, JSON.stringify(session));
  });
  guidanceState.outcome.rjfm_departure_guidance = rjfmValidUnavailableGuidanceFixture;
  await page.route("**/api/application-session", async (route) => {
    const bootstrap = await (await route.fetch()).json();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...bootstrap, state: guidanceState }),
    });
  }, { times: 1 });
  await page.reload();

  const statusCoverageGuidance = page.getByRole("region", {
    name: "RJFM北方面出発ガイダンス",
  });
  await expect(statusCoverageGuidance.getByRole("article", {
    name: "RWY 09 候補 成立",
  })).toBeVisible();
  await expect(statusCoverageGuidance.getByRole("article", {
    name: "RWY 27 候補 算出不可",
  })).toContainText("採用済みの風データがないため算出できません。");
  const statusCoverageLegend = page.getByRole("group", { name: "RJFMガイダンス凡例" });
  await expect(statusCoverageLegend).toContainText("RWY 09 成立");
  await expect(statusCoverageLegend).not.toContainText("RWY 27");
  await expect(statusCoverageLegend.locator("span").first()).toHaveCSS("font-size", "12px");
  await expect(statusCoverageGuidance.locator(".rjfm-candidate-metrics dt").first()).toHaveCSS(
    "font-size",
    "12px",
  );
  await expect(statusCoverageGuidance.locator(".rjfm-candidate.is-unavailable .rjfm-status"))
    .toHaveCSS("color", "rgb(51, 74, 96)");
  await expect(page.locator(".rjfm-guidance-path.is-rwy-09")).toHaveCount(1);
  await expect(page.locator(".rjfm-guidance-path.is-unavailable")).toHaveCount(0);

  const rejectedAirspaceLegend = page.getByRole("group", {
    name: "RJFMガイダンス凡例",
  });
  for (const rejectedMode of [
    "malformed",
    "oversized",
    "missing-polygon",
    "duplicate-polygon",
    "unexpected-polygon",
    "unexpected-geometry",
    "http-error",
  ] as const) {
    await reloadWithGsiFixtureMode(page, rejectedMode, guidanceState);
    await expect(rejectedAirspaceLegend).toContainText(
      "空域情報を取得できず非表示",
    );
    await expect(page.locator(".rjfm-training-airspace")).toHaveCount(0);
    await expect(page.locator(".rjfm-training-airspace-boundary")).toHaveCount(0);
    await expect(airspaceCredit).toHaveCount(0);
    await expect(attribution.getByRole("link", { name: "OpenStreetMap", exact: true })).toBeVisible();
    await expect(page.locator(".rjfm-pca-boundary")).toHaveCount(1);
    await expect(page.locator(".rjfm-pca-exclusion")).toHaveCount(0);
  }

  await reloadWithGsiFixtureMode(
    page,
    "http-error-with-peer-pending",
    guidanceState,
  );
  await expect(rejectedAirspaceLegend).toContainText(
    "空域情報を取得できず非表示",
  );
  await expect.poll(() => didGsiPendingPeerAbort(page), {
    message: "the pending peer GSI request should be aborted after the first tile fails",
  }).toBe(true);
  await expect(page.locator(".rjfm-training-airspace")).toHaveCount(0);
  await expect(page.locator(".rjfm-training-airspace-boundary")).toHaveCount(0);
  await expect(page.locator(".rjfm-pca-boundary")).toHaveCount(1);
  expect(pageErrors).toEqual([]);
});

test("FTD route settings and checkpoint CRUD are available from the web UI", async ({ page }) => {
  const runtimeErrors: string[] = [];
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  await page.goto("/");
  await expect(page).toHaveTitle(/NavMate/);
  await expect(page.locator("body")).not.toBeEmpty();
  await expect(
    page.locator("[data-nextjs-dialog], .vite-error-overlay, #webpack-dev-server-client-overlay"),
  ).toHaveCount(0);
  await importKmlCandidate(page);
  await confirmImportedDraft(page);

  await page.getByLabel("気象モード").selectOption("FTD");
  await expect(page.getByLabel("地上風向 ° FROM")).toHaveValue("360");
  await expect(page.getByLabel("地上風速 kt")).toHaveValue("15");
  await expect(page.getByLabel("5,000 ft風向 ° FROM")).toHaveValue("270");
  await expect(page.getByLabel("5,000 ft風速 kt")).toHaveValue("30");
  const save = page.getByRole("button", { name: "保存", exact: true });
  const invalidSubmissions: string[] = [];
  const observeInvalidSubmission = (request: import("@playwright/test").Request) => {
    if (request.url().endsWith("/api/projects/save") || request.url().endsWith("/api/calculation-jobs")) {
      invalidSubmissions.push(request.url());
    } else if (request.url().endsWith("/api/project") && request.method() === "PUT") {
      const direction = request.postDataJSON().ftd_weather?.surface_wind?.direction_deg_from;
      if (direction !== undefined && (!Number.isInteger(direction) || direction < 1 || direction > 360)) {
        invalidSubmissions.push(request.url());
      }
    }
  };
  page.on("request", observeInvalidSubmission);
  for (const invalidDirection of ["0", "1.5"]) {
    await page.getByLabel("地上風向 ° FROM").fill(invalidDirection);
    await save.click();
    await expect(page.getByRole("alert")).toContainText("FTD固定気象は、地上と5,000 ftの風向・風速を範囲内で入力してください。");
    expect(invalidSubmissions).toEqual([]);
    await page.getByRole("button", { name: "メッセージを閉じる" }).click();
  }
  page.off("request", observeInvalidSubmission);
  await page.getByLabel("地上風向 ° FROM").fill("350");
  await page.getByLabel("地上風速 kt").fill("10");
  await page.getByLabel("5,000 ft風向 ° FROM").fill("10");
  await page.getByLabel("5,000 ft風速 kt").fill("20");
  await page.getByLabel("5,000 ft風向 ° FROM").fill("360");
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByText("プロジェクトを保存しました。", { exact: true })).toBeVisible();

  const stateAfterConfirm = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    return await response.json() as WebState;
  });
  expect(stateAfterConfirm.project?.weather_mode).toBe("FTD");
  expect(stateAfterConfirm.project?.ftd_weather?.wind_at_5000_ft.speed_kt).toBe(20);
  expect(stateAfterConfirm.project?.ftd_weather?.wind_at_5000_ft.direction_deg_from).toBe(360);

  const routePanel = page.getByRole("region", { name: "経路地図とLeg設定" });
  const editor = routePanel.locator(".planning-pane");
  await editor.getByRole("button", { name: "チェックポイントを追加" }).click();
  await expect(editor.getByLabel("関連Leg")).toHaveCount(0);
  const mapFrame = routePanel.locator("#route-map-frame");
  await expect(editor.getByRole("button", { name: "地図上の地点をクリック" })).toHaveCount(0);
  await expect(mapFrame).toHaveClass(/is-picking-checkpoint/);
  await expect(mapFrame).toHaveCSS("touch-action", "none");
  await expect(mapFrame).toHaveCSS("overscroll-behavior", "contain");
  await expect(routePanel.locator(".route-map")).toHaveCSS("touch-action", "none");
  expect(await mapFrame.evaluate((element) => getComputedStyle(element).boxShadow)).toContain(
    "rgba(11, 31, 51, 0.58)",
  );
  await routePanel.locator(".route-map").click({ position: { x: 300, y: 200 } });
  await expect(mapFrame).not.toHaveClass(/is-picking-checkpoint/);
  const draftMarker = routePanel.locator(".checkpoint-draft-marker");
  await expect(draftMarker).toHaveCount(1);
  await expect(routePanel.getByText("仮CP（未保存）", { exact: true })).toBeVisible();
  await expect(editor.getByLabel("緯度")).toHaveCount(0);
  await expect(editor.getByLabel("経度")).toHaveCount(0);
  const nameWarning = editor.getByText(
    "チェックポイントの名称・未入力（入力必須）",
    { exact: true },
  );
  await expect(nameWarning).toBeVisible();
  await expect(nameWarning).toHaveCSS("color", "rgb(180, 35, 24)");
  await expect(editor.getByLabel("名称")).toHaveAttribute("aria-invalid", "true");
  await expect(editor.getByLabel("名称")).toHaveCSS("border-top-color", "rgb(180, 35, 24)");
  await expect(editor.getByText("Blocking", { exact: true })).toHaveCount(0);
  const draftMarkerStroke = await draftMarker.getAttribute("stroke");
  expect(draftMarkerStroke).toBe("#6e4aa0");

  const originalZoom = await page.evaluate(() => JSON.parse(localStorage.getItem("autonavlog.map-viewport.v1.anonymous.last")!).zoom);
  await clickMapCoordinate(page, 35, 140);
  await expect(editor.getByText(
    "Leg線分内にabeam点があり、横ずれ10 NM以内となる関連Legがありません。",
  )).toBeVisible();
  await expect(editor.getByRole("button", { name: "追加", exact: true })).toBeDisabled();

  await zoomMapTo(page, originalZoom);
  await clickMapCoordinate(page, 32.389063, 131.597572);
  const linkedSection = editor.getByLabel("関連Leg");
  await expect(linkedSection).toBeVisible();
  await expect(linkedSection.locator("option")).toHaveCount(3);
  await editor.locator("select option").first().evaluate((option) => {
    option.textContent =
      "Leg 2: 変針点 UMK(MZE 004/6.2,NHT6.0) → 変針点 OMARU(NHT 171/11.4)（CRUISE）";
  });
  for (const width of [1100, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    const bounds = await routePanel.evaluate((element) => {
      const editor = element.querySelector(".planning-pane")?.getBoundingClientRect();
      const map = element.querySelector("#route-map-frame")?.getBoundingClientRect();
      const routeTable = element.querySelector(".route-timeline")?.getBoundingClientRect();
      const form = element.querySelector(".checkpoint-form")?.getBoundingClientRect();
      const select = element.querySelector(".checkpoint-form select")?.getBoundingClientRect();
      const actions = element.querySelector(".checkpoint-form-actions")?.getBoundingClientRect();
      return editor && map && routeTable && form && select && actions
        ? {
            editorTop: editor.top,
            editorBottom: editor.bottom,
            mapBottom: map.bottom,
            routeTableTop: routeTable.top,
            formLeft: form.left,
            formRight: form.right,
            selectLeft: select.left,
            selectRight: select.right,
            actionsLeft: actions.left,
            actionsRight: actions.right,
          }
        : null;
    });
    expect(bounds, `${width}pxでチェックポイントフォームが表示されること`).not.toBeNull();
    expect(bounds!.selectLeft).toBeGreaterThanOrEqual(bounds!.formLeft);
    expect(bounds!.selectRight).toBeLessThanOrEqual(bounds!.formRight);
    expect(bounds!.actionsLeft).toBeGreaterThanOrEqual(bounds!.formLeft);
    expect(bounds!.actionsRight).toBeLessThanOrEqual(bounds!.formRight);
  }
  await clickMapCoordinate(page, 32.482176, 131.517485);
  await expect(editor.getByLabel("関連Leg")).toHaveCount(0);
  await expect(editor.getByText(/関連Legがありません/)).toHaveCount(0);
  await editor.getByLabel("名称").fill("訓練CP");
  await expect(nameWarning).toHaveCount(0);
  await expect(editor.getByLabel("名称")).not.toHaveAttribute("aria-invalid");
  const addCheckPoint = editor.getByRole("button", { name: "追加", exact: true });
  await expect(addCheckPoint).toBeEnabled();
  await addCheckPoint.click();
  await expect(routePanel.getByText("訓練CP", { exact: true })).toBeVisible();
  const confirmedMarker = routePanel.locator(".checkpoint-confirmed-marker");
  await expect(confirmedMarker).toHaveCount(1);
  expect(await confirmedMarker.getAttribute("stroke")).toBe("#9b5b13");
  expect(await confirmedMarker.getAttribute("stroke")).not.toBe(draftMarkerStroke);
  await expect(editor.getByText(/Leg内 .* NM/)).toBeVisible();
  const checkpointState = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    return await response.json() as WebState;
  });
  const expectedAutomaticSection = checkpointState.project?.sections.find(
    (section) => section.sequence === 1,
  );
  expect(expectedAutomaticSection).toBeDefined();
  expect(checkpointState.project?.visual_references[0]?.linked_section_id).toBe(
    expectedAutomaticSection!.id,
  );

  await editor.getByRole("button", { name: "訓練CPを編集" }).click();
  await editor.getByLabel("名称").fill("訓練CP改");
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(editor.getByText("訓練CP改", { exact: true })).toBeVisible();

  page.once("dialog", (dialog) => void dialog.accept());
  await editor.getByRole("button", { name: "訓練CP改を削除" }).click();
  await expect(editor.locator(".checkpoint-item")).toHaveCount(0);
  await expect(editor.getByText("まだチェックポイントはありません。")).toHaveCount(0);
  await expect(editor.getByRole("button", { name: "チェックポイントを追加" })).toBeEnabled();
  expect(runtimeErrors).toEqual([]);
});

test("changed departure ALT appears in the corresponding NAV LOG input", async ({ page }) => {
  await page.goto("/");
  await calculateNavLog(page, { ftd: true });

  const calculate = page.getByRole("button", { name: "NAV LOGを再計算" });
  await page.locator(".altitude-candidate-select").first().selectOption("custom");
  await page.getByLabel(/出発Legの計画高度$/).first().fill("5500");
  await expect(calculate).toBeEnabled();
  await calculate.click();

  const altitudeInput = page.locator(".nav-log-table").getByLabel(/計画高度$/).first();
  await expect(altitudeInput).toHaveValue("5500");
});

test("Legacy VOR columns use the selected station and route coordinates", async ({ page }) => {
  await page.goto("/");
  await calculateNavLog(page, { ftd: true });
  await page.getByRole("radio", { name: "通常", exact: true }).click();
  const firstParent = page.locator(".nav-log-table .nav-leg-heading-row").first();
  await page.getByRole("checkbox", { name: "RAD反方位" }).uncheck();
  await expect(page.locator(".vor-reference-header")).toHaveText([/MZE/, /TFE/]);
  await page.getByRole("button", { name: "VOR/DME列を追加" }).click();
  const vorSelect = page.getByLabel("VOR基準局");
  await expect(vorSelect.locator("option")).toHaveCount(33);
  const orderedVorIdentifiers = await vorSelect.locator("option").evaluateAll((options) => (
    options.slice(2).map((option) => (option as HTMLOptionElement).value)
  ));
  expect(orderedVorIdentifiers.slice(0, 5)).toEqual(["KGE", "HKC", "KUE", "SWE", "UBE"]);
  expect(orderedVorIdentifiers.slice(5)).toEqual(
    [...orderedVorIdentifiers.slice(5)].sort((left, right) => left.localeCompare(right)),
  );
  await vorSelect.selectOption("__AUTO__");
  await expect(vorSelect.locator("option:checked")).toHaveText("自動 KGE");
  const vorState = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error(`state request failed: ${response.status}`);
    return await response.json() as WebState;
  });
  const firstParentProjection = vorState.outcome?.display_rows.find(
    (row) => row.row_type === "PHYSICAL_LEG_SUMMARY",
  );
  if (firstParentProjection === undefined) throw new Error("parent NAV LOG row is missing");
  expect(firstParentProjection.to_latitude_deg).toBeCloseTo(32.4, 6);
  expect(firstParentProjection.to_longitude_deg).toBeCloseTo(131.5, 6);
  const automaticVorText = await firstParent.locator("td").nth(1).textContent();
  expect(automaticVorText).toBe("012 / 31.4");
  expect(automaticVorText).not.toBe("105 / 0.6");
  expect(automaticVorText).not.toMatch(/°|NM/);
  await vorSelect.selectOption("HKC");
  await expect(vorSelect).toHaveValue("HKC");
  const manualVorText = await firstParent.locator("td").nth(0).textContent();
  expect(manualVorText).toBe("055 / 62.9");
  expect(manualVorText).not.toBe(automaticVorText);
  await expect(firstParent.locator(".vor-reference-cell").first()).toHaveAttribute(
    "title",
    "HKC 局からTOへのRAD / 距離（表示専用セル）",
  );
  const destinationProjection = vorState.outcome?.display_rows.find(
    (row) => row.row_type === "DESTINATION_INFO",
  );
  if (destinationProjection === undefined) throw new Error("destination NAV LOG row is missing");
  expect(destinationProjection.to_latitude_deg).toBeCloseTo(33.4794444444, 6);
  expect(destinationProjection.to_longitude_deg).toBeCloseTo(131.7372222222, 6);
  await expect(page.locator(".nav-destination-info-row .vor-reference-cell").first()).toHaveText(
    "035 / 121.7",
  );
  await vorSelect.selectOption("AKE");
  await expect(vorSelect).toHaveValue("AKE");
  await expect(firstParent.locator(".vor-reference-cell").first()).toHaveText("101 / 68.2");
  await expect(firstParent.locator(".vor-reference-cell").first()).toHaveAttribute(
    "title", "AKE 局からTOへのRAD / 距離（表示専用セル）",
  );
  await expect(page.locator(".nav-destination-info-row .vor-reference-cell").first()).toHaveText("060 / 99.5");
  await vorSelect.selectOption("SUC");
  await expect(vorSelect.locator("option:checked")).toHaveText("SUC — SHIMIZU (VORTAC)");
  await expect(vorSelect).toHaveAttribute("title", "AIP 2026-10-01 / 局からTOへのRAD・距離");
  await expect(firstParent.locator(".vor-reference-cell").first()).toHaveText("262 / 78.8");
  await expect(page.locator(".nav-destination-info-row .vor-reference-cell").first()).toHaveText("312 / 76.8");
  await vorSelect.selectOption("AKE");
  await expect(vorSelect).toHaveAttribute("title", "AIP 2026-08-06 / 局からTOへのRAD・距離");
  await expect(firstParent.locator(".vor-reference-cell").first()).toHaveText("101 / 68.2");
});

test("Legacy NAV LOG applies lesson precision to courses and leg totals", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-23T00:00:00Z"));
  await page.goto("/");
  await calculateNavLog(page, { ftd: true });
  await page.getByRole("radio", { name: "四捨五入", exact: true }).click();
  const firstParent = page.locator(".nav-leg-heading-row").first();
  await expect(firstParent.locator("td:nth-last-child(14)")).toHaveText(/^\d{3}$/);
  await expect(firstParent.locator("td:nth-last-child(13)")).toHaveText("+8");
  await expect(firstParent.locator("td:nth-last-child(12)")).toHaveText(/^\d{3}$/);
  const course = await firstParent.locator("td:nth-last-child(14)").textContent();
  const variation = await firstParent.locator("td:nth-last-child(13)").textContent();
  const magneticCourse = await firstParent.locator("td:nth-last-child(12)").textContent();
  // MC rounds the sum of the unrounded course and WMM declination.
  expect([course, variation, magneticCourse]).toEqual(["005", "+8", "012"]);
  await expect(firstParent.locator("td:nth-last-child(8)")).toHaveText(
    /^\d+(?:\.5)? \/ \d+(?:\.5)?$/,
  );
  await expect(firstParent.locator("td:nth-last-child(6)")).toHaveText(
    /^\d+(?:\.5)? \/ \d+(?:\.5)?$/,
  );
  await expect(firstParent.locator("td:nth-last-child(2)")).toHaveText(
    /^\d+\.\d \/ \d+\.\d$/,
  );
  const firstDetail = page.locator(".nav-log-table .nav-leg-detail-row").first();
  await expect(firstDetail.locator("td:nth-last-child(8)")).toHaveText(/^\d+(?:\.5)?$/);
  await expect(firstDetail.locator("td:nth-last-child(6)")).toHaveText(/^\d+(?:\.5)?$/);
  const displayedWca = await firstDetail.locator("td:nth-last-child(10)").textContent();
  const displayedHeading = await firstDetail.locator("td:nth-last-child(9)").textContent();
  expect((Number(magneticCourse) + Number(displayedWca) + 360) % 360).toBe(
    Number(displayedHeading),
  );
  await expect(page.getByText("DESCENT_END", { exact: true })).toHaveCount(0);
  await expect(page.locator(".nav-leg-heading-row")).not.toHaveCount(0);
});

test("Legacy TIME / FUEL PLAN stays below the scrolling NAV LOG", async ({ page }) => {
  await page.goto("/");
  await calculateNavLog(page, { ftd: true });
  const fuelTable = page.locator(".fuel-plan-table");
  await expect(fuelTable.locator("col")).toHaveCount(5);
  await expect(fuelTable.getByText("TAXI・RUN UP", { exact: true })).toBeVisible();
  await expect(fuelTable.getByText("MIN REQUIRED", { exact: true })).toBeVisible();
  await expect(fuelTable.locator("tbody tr")).toHaveCount(10);
  const tableLayout = await page.locator(".nav-log-section").evaluate((section) => {
    const scroll = section.querySelector<HTMLElement>(".nav-log-scroll");
    const planTable = section.querySelector<HTMLElement>(".fuel-plan-table");
    if (scroll === null || planTable === null) {
      throw new Error("NAV LOG main and TIME / FUEL PLAN tables are missing");
    }
    const scrollBox = scroll.getBoundingClientRect();
    const planBox = planTable.getBoundingClientRect();
    return {
      fuelWidth: planTable.offsetWidth,
      fuelTop: planBox.top,
      scrollBottom: scrollBox.bottom,
      fuelRowHeight: planTable.querySelector<HTMLElement>("tbody tr")?.offsetHeight ?? 0,
      fuelAmountAlignment: getComputedStyle(
        planTable.querySelector<HTMLElement>(".fuel-amount")!,
      ).justifyContent,
      fuelInsideScroll: scroll.contains(planTable),
    };
  });
  expect(tableLayout.fuelInsideScroll).toBe(false);
  expect(tableLayout.fuelTop).toBeGreaterThanOrEqual(tableLayout.scrollBottom - 1);
  expect(tableLayout.fuelWidth).toBeLessThanOrEqual(430);
  expect(tableLayout.fuelRowHeight).toBeLessThanOrEqual(25);
  expect(tableLayout.fuelAmountAlignment).toBe("center");
});

test("Legacy numeric edits fit narrow NAV LOG cells", async ({ page }) => {
  await page.goto("/");
  await calculateNavLog(page, { ftd: true });
  const altitudeInput = page.locator(".nav-log-table").getByLabel(/計画高度$/).first();
  await page.setViewportSize({ width: 390, height: 844 });
  const toat = page.locator(".nav-log-table").getByLabel(/手動気温$/).first();
  const tas = page.locator(".nav-log-table").getByLabel(/手動TAS$/).first();
  for (const [input, value] of [[altitudeInput, "25000"], [toat, "-80.0"], [tas, "300"]] as const) {
    await input.fill(value);
    await expect(input).toHaveValue(value);
    const fitting = await input.evaluate((element) => ({
      inputFits: element.scrollWidth <= element.clientWidth,
      cellFits: element.closest("td")?.scrollWidth <= element.closest("td")?.clientWidth,
      width: element.getBoundingClientRect().width,
    }));
    expect(fitting.width).toBeGreaterThan(0);
    expect(fitting.inputFits).toBe(true);
    expect(fitting.cellFits).toBe(true);

  }
});


test("NAV LOG summary, sticky route names, and TIME / FUEL PLAN remain stable across scroll", async ({ page }, testInfo: TestInfo) => {
  await page.goto("/");
  await calculateNavLog(page);

  const summary = page.locator(".nav-log-summary");
  const scroll = page.locator(".nav-log-scroll");
  const fuel = page.locator(".fuel-plan-section");
  const table = page.locator(".nav-log-table");
  await expect(summary.getByText("TTL DIST", { exact: true })).toBeVisible();
  await expect(summary.getByText("TTL TIME", { exact: true })).toBeVisible();
  const calculatedState = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error(`state request failed: ${response.status}`);
    return await response.json() as WebState;
  });
  const calculatedSummary = calculatedState.outcome?.summary;
  if (calculatedSummary === null || calculatedSummary === undefined) {
    throw new Error("CalculationOutcome summary is unavailable");
  }
  await expect(summary).toContainText(`${calculatedSummary.distance.text} NM`);
  await expect(summary).toContainText(calculatedSummary.time.text ?? "未取得");
  expect(calculatedState.project?.weather_mode).toBe("FORECAST");
  await expect(page.locator(".nav-log-heading")).toContainText(
    `予報実行ID: ${calculatedState.outcome?.selected_forecast_run_id}`,
  );
  const destinationWind = summary.getByLabel("目的地空港の風予報");
  await expect(destinationWind).not.toContainText("出典:");
  await expect(destinationWind).not.toContainText("到着区間の計算はCALMです。");
  await expect(destinationWind.locator("strong")).toContainText("目的地風:");
  await expect(fuel.getByRole("heading", { name: "TIME / FUEL PLAN" })).toBeVisible();
  const dismissNotice = page.getByLabel("メッセージを閉じる");
  if (await dismissNotice.count()) await dismissNotice.first().click();
  for (let index = 0; index < 5; index += 1) {
    await page.getByRole("button", { name: "VOR/DME列を追加" }).click();
  }

  for (const width of [390, 1100, 1440] as const) {
    await page.setViewportSize({ width, height: 900 });
    const [summaryBox, scrollBox, fuelBox] = await Promise.all([
      summary.boundingBox(), scroll.boundingBox(), fuel.boundingBox(),
    ]);
    if (!summaryBox || !scrollBox || !fuelBox) throw new Error("NAV LOG layout is missing");
    expect(summaryBox.y + summaryBox.height).toBeLessThanOrEqual(scrollBox.y + 1);
    expect(fuelBox.y).toBeGreaterThanOrEqual(scrollBox.y + scrollBox.height - 1);
    expect(summaryBox.x).toBeGreaterThanOrEqual(0);
    expect(fuelBox.x).toBeGreaterThanOrEqual(0);

    await scroll.evaluate((element) => { element.scrollLeft = 0; });
    const before = await Promise.all([
      table.locator("th.route-from-cell").first().boundingBox(),
      table.locator("th.route-to-cell").first().boundingBox(),
      table.locator("td.route-from-cell").first().boundingBox(),
      table.locator("td.route-to-cell").first().boundingBox(),
      summary.boundingBox(),
      fuel.boundingBox(),
    ]);
    await scroll.evaluate((element) => { element.scrollLeft = 420; });
    const after = await Promise.all([
      table.locator("th.route-from-cell").first().boundingBox(),
      table.locator("th.route-to-cell").first().boundingBox(),
      table.locator("td.route-from-cell").first().boundingBox(),
      table.locator("td.route-to-cell").first().boundingBox(),
      summary.boundingBox(),
      fuel.boundingBox(),
    ]);
    if (before.some((box) => box === null) || after.some((box) => box === null)) {
      throw new Error("NAV LOG scroll geometry is missing");
    }
    const actualScrollLeft = await scroll.evaluate((element) => element.scrollLeft);
    const expectedFromLeft = Math.max(before[0].x - actualScrollLeft, scrollBox.x);
    const expectedToLeft = Math.max(
      before[1].x - actualScrollLeft,
      expectedFromLeft + after[0].width,
    );
    expect(Math.abs(after[0].x - expectedFromLeft)).toBeLessThanOrEqual(2);
    expect(Math.abs(after[1].x - expectedToLeft)).toBeLessThanOrEqual(2);
    expect(Math.abs(after[2].x - expectedFromLeft)).toBeLessThanOrEqual(2);
    expect(Math.abs(after[3].x - expectedToLeft)).toBeLessThanOrEqual(2);
    expect(Math.abs(after[4].x - before[4].x)).toBeLessThanOrEqual(1);
    expect(Math.abs(after[5].x - before[5].x)).toBeLessThanOrEqual(1);
    expect(Math.abs(after[4].width - before[4].width)).toBeLessThanOrEqual(1);
    expect(Math.abs(after[5].width - before[5].width)).toBeLessThanOrEqual(1);
  }
  const removeButtons = page.getByRole("button", { name: /VOR\/DME .*列目を削除/ });
  while (await removeButtons.count()) {
    await removeButtons.first().click();
  }
  const section = page.locator(".nav-log-section");
  for (const width of [390, 1100, 1440] as const) {
    await page.setViewportSize({ width, height: 900 });
    await section.screenshot({
      path: testInfo.outputPath(`nav-log-summary-${width}.png`),
    });
  }
});

test("VOR/DME reference columns can be added, configured independently, and removed", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.goto("/");
  await calculateNavLog(page);

  const table = page.locator(".nav-log-table");
  const scroll = page.locator(".nav-log-scroll");
  const firstRow = table.locator(".nav-leg-heading-row").first();
  const initialWidth = (await table.boundingBox())?.width ?? 0;
  const vorState = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error(`state request failed: ${response.status}`);
    return await response.json() as WebState;
  });
  const firstRowProjection = vorState.outcome?.display_rows.find(
    (row) => row.row_type === "PHYSICAL_LEG_SUMMARY",
  );
  if (firstRowProjection === undefined) throw new Error("parent NAV LOG row is missing");
  expect(firstRowProjection.to_latitude_deg).toBeCloseTo(32.4, 6);
  expect(firstRowProjection.to_longitude_deg).toBeCloseTo(131.5, 6);

  await page.getByRole("checkbox", { name: "RAD反方位" }).uncheck();
  await expect(page.getByLabel("VOR基準局")).toHaveCount(0);
  await expect(firstRow.locator(".vor-reference-cell")).toHaveCount(2);
  await page.getByRole("button", { name: "VOR/DME列を追加" }).click();

  await page.getByRole("button", { name: "VOR/DME列を追加" }).click();
  await expect(page.getByLabel(/^VOR基準局/)).toHaveCount(2);
  await expect(firstRow.locator(".vor-reference-cell")).toHaveCount(4);
  const addedVor = page.getByLabel("VOR基準局", { exact: true });
  const originalVor = page.getByLabel("VOR基準局 2");
  await expect(addedVor).toHaveValue("");
  await originalVor.selectOption("__AUTO__");
  await expect(firstRow.locator(".vor-reference-cell").nth(0)).toHaveText("—");
  await expect(firstRow.locator(".vor-reference-cell").nth(2)).toHaveText(
    "012 / 31.4",
  );

  await addedVor.selectOption("HKC");
  await expect(firstRow.locator(".vor-reference-cell").nth(0)).toHaveText(
    "055 / 62.9",
  );
  await expect(originalVor.locator('option[value="HKC"]')).toHaveCount(0);
  await addedVor.selectOption("");
  await expect(addedVor).toHaveValue("");
  await expect(originalVor.locator('option[value="HKC"]')).toHaveCount(1);
  await addedVor.selectOption("__AUTO__");
  await expect(addedVor).toHaveValue("__AUTO__");
  expect(await firstRow.locator(".vor-reference-cell").nth(0).textContent()).not.toBe(
    await firstRow.locator(".vor-reference-cell").nth(1).textContent(),
  );
  await expect(firstRow.locator(".route-from-cell")).toHaveText("RJFM");
  expect((await table.boundingBox())?.width ?? 0).toBe(initialWidth + 180);
  expect(await scroll.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(1);

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(firstRow.locator(".vor-reference-cell")).toHaveCount(4);
  await expect(firstRow.locator(".route-from-cell")).toHaveText("RJFM");
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(1);

  await page.getByRole("button", { name: "VOR/DME 1列目を削除" }).click();
  await expect(page.getByLabel(/^VOR基準局/)).toHaveCount(1);
  await expect(page.getByLabel("VOR基準局", { exact: true })).toHaveValue("__AUTO__");
  await expect(firstRow.locator(".vor-reference-cell")).toHaveCount(3);
  await page.getByRole("button", { name: "VOR/DME 1列目を削除" }).click();
  await expect(firstRow.locator(".vor-reference-cell")).toHaveCount(2);
  await expect(page.getByRole("button", { name: /VOR\/DME .*列目を削除/ })).toHaveCount(0);
});

test("climb and descent legs show magnetic-course altitude candidates", async ({ page }) => {
  await page.goto("/");

  const openPaste = page.getByRole("button", { name: "Google Earth からペースト" });
  await openPaste.click();
  const dialog = page.getByRole("dialog", { name: "KML/XMLを貼り付け" });
  await dialog.getByRole("textbox").fill(kml);
  await dialog.getByRole("button", { name: "貼付KMLを読み込む" }).click();
  await expect(dialog).toBeHidden();
  await confirmImportedDraft(page);

  const phaseSelects = page.getByLabel(/出発LegのPhase/);
  await page.getByRole("button", { name: "変更", exact: true }).click();
  await expect(phaseSelects.nth(0)).toBeEnabled();
  await phaseSelects.nth(0).selectOption("CLIMB");
  await phaseSelects.nth(2).selectOption("DESCENT");

  const climbCandidate = page.getByLabel(/出発Legの上昇先の巡航高度候補/);
  const descentCandidate = page.getByLabel(/出発Legの降下開始時の巡航高度候補/);
  await expect(climbCandidate).toBeVisible();
  await expect(descentCandidate).toBeVisible();
  await expect(climbCandidate.locator("option")).not.toHaveCount(0);
  await expect(descentCandidate.locator("option")).not.toHaveCount(0);
  // Static explanatory copy was removed; the controls retain the altitude basis.
  await expect(
    page.getByText(/上昇のALTは上昇先、降下のALTは降下開始時の巡航高度/),
  ).toHaveCount(0);

  const climbAltitude = await climbCandidate.locator("option").first().getAttribute("value");
  const descentAltitude = await descentCandidate.locator("option").first().getAttribute("value");
  if (climbAltitude === null || descentAltitude === null) {
    throw new Error("Climb or descent altitude candidate is missing");
  }
  await climbCandidate.selectOption(climbAltitude);
  await descentCandidate.selectOption(descentAltitude);
  await expect(climbCandidate).toHaveValue(climbAltitude);
  await expect(descentCandidate).toHaveValue(descentAltitude);
  const descentRow = page.locator(".timeline-leg").filter({ has: descentCandidate });
  await descentCandidate.selectOption("custom");
  const descentInput = descentRow.getByLabel(/出発Legの計画高度/);
  for (const altitude of ["3000", "3100"]) {
    await descentInput.fill(altitude);
    await expect(descentCandidate).toHaveValue("custom");
    await expect(descentRow).toHaveCSS("background-color", "rgb(254, 242, 214)");
    await expect(descentRow).not.toContainText("候補外（警告）");
  }
  await descentCandidate.selectOption(descentAltitude);
  await expect(descentInput).toHaveCount(0);
});

test("NAV LOG safe inputs validate and recalculate automatically", async ({ page }) => {
  await page.goto("/");
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  await calculateNavLog(page, { ftd: true });

  const recalculationRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/project/recalculate")) {
      recalculationRequests.push(request.url());
    }
  });

  const altitude = page.locator(".nav-log-table").getByLabel(/計画高度$/).first();
  const altitudeResponse = page.waitForResponse(
    (response) => response.url().endsWith("/api/project/recalculate") && response.ok(),
  );
  await altitude.fill("5500");
  await altitudeResponse;
  await expect(page.getByText("自動再計算しました。", { exact: true })).toBeVisible();
  const manualRecalculation = page.waitForResponse(
    (response) => response.url().endsWith("/api/calculation-jobs") && response.ok(),
  );
  await page.getByRole("button", { name: "NAV LOGを再計算" }).click();
  await manualRecalculation;
  await expect(page.getByText("NAV LOGを更新しました", { exact: true })).toBeVisible();
  await expect(altitude).toHaveValue("5500");

  const windDirection = page.locator(".nav-log-table").getByLabel(/手動風向$/).first();
  const windSpeed = page.locator(".nav-log-table").getByLabel(/手動風速$/).first();
  const requestCount = recalculationRequests.length;
  await windDirection.fill("270");
  await expect(page.getByText(/入力を確認してください。直前の正常な計算結果/)).toBeVisible();
  await expect(windDirection).toHaveAttribute("aria-invalid", "true");
  await page.waitForTimeout(850);
  expect(recalculationRequests).toHaveLength(requestCount);
  const saveResponse = page.waitForResponse(
    (response) => response.url().endsWith("/api/projects/save") && response.ok(),
  );
  await openProjectMenu(page);
  await page.getByLabel("プロジェクト", { exact: true }).fill("訓練航法 8月");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  const savedResponse = await saveResponse;
  expect((await savedResponse.request().postDataJSON()).name).toBe("訓練航法 8月");
  await expect(page.getByLabel("プロジェクト", { exact: true })).toHaveValue("訓練航法 8月");
  await expect(page.locator(".saved-project-control")).toContainText("訓練航法 8月");
  await expect(windDirection).toHaveValue("270");
  await expect(windDirection).toHaveAttribute("aria-invalid", "true");

  const windResponse = page.waitForResponse(
    (response) => response.url().endsWith("/api/project/recalculate") && response.ok(),
  );
  await windSpeed.fill("15");
  await windResponse;
  await expect(page.getByText("自動再計算しました。", { exact: true })).toBeVisible();
  await expect(windDirection).toHaveAttribute("aria-invalid", "false");
  const splitRows = page.locator(".nav-log-table .nav-leg-detail-row");
  await expect(splitRows.first().getByLabel(/手動風向$/)).toHaveAttribute("aria-label", /→RCA 手動風向$/);
  await expect(splitRows.nth(1).getByLabel(/手動風向$/)).toHaveAttribute("aria-label", /^RCA→/);
  const cruiseWindDirection = splitRows.nth(1).getByLabel(/手動風向$/);
  const cruiseWindSpeed = splitRows.nth(1).getByLabel(/手動風速$/);
  await cruiseWindDirection.fill("180");
  await expect(cruiseWindDirection).toHaveAttribute("aria-invalid", "true");
  const cruiseWindResponse = page.waitForResponse(
    (response) => response.url().endsWith("/api/project/recalculate") && response.ok(),
  );
  await cruiseWindSpeed.fill("20");
  const cruiseResponse = await cruiseWindResponse;
  await expect(page.getByText("自動再計算しました。", { exact: true })).toBeVisible();
  await expect(windDirection).toHaveValue("270");
  await expect(windSpeed).toHaveValue("15");
  const payload = cruiseResponse.request().postDataJSON() as {
    sections: Array<Record<string, unknown>>;
  };
  expect(payload.sections[0]).toMatchObject({
    manual_wind_direction_deg: 270,
    manual_wind_speed_kt: 15,
    manual_wind_by_phase: { CRUISE: { direction_deg_from: 180, speed_kt: 20 } },
  });
  await expect(page.getByRole("heading", { name: "NAV LOG", exact: true })).toBeVisible();
  await expect(page.locator("body")).not.toBeEmpty();
  await expect(
    page.locator("[data-nextjs-dialog], .vite-error-overlay, #webpack-dev-server-client-overlay"),
  ).toHaveCount(0);
  const unexpectedConsoleErrors = consoleErrors.filter(
    (message) => !message.includes("401 (Unauthorized)"),
  );
  expect(unexpectedConsoleErrors).toEqual([]);
  await page.screenshot({ path: "/tmp/autonavlog-phase-wind.png", fullPage: false });
  await expect(page.locator(".nav-log-table th").nth(7)).toHaveText("TC");
  await expect(page.locator(".derived-readonly-cell").first()).toHaveAttribute("title", /表示専用セル/);
});

for (const width of [1100, 1440]) {
  test(`EOC TOAT stays visible for equal and different phase values at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/");
    await calculateNavLog(page, { backtrackedEoc: true, ftd: true });
    let state = await page.evaluate(async () => (await fetch("/api/state")).json()) as WebState;
    const firstDescent = () => state.outcome!.sections.find(section => section.phase === "DESCENT")!;
    const descentRow = () => state.outcome!.display_rows.find(row => (
      row.row_type === "CALCULATION_ZONE" && row.source_result_sequence === firstDescent().sequence
    ))!;
    const findCruiseRow = () => state.outcome!.display_rows.find(row => (
      row.row_type === "PHYSICAL_LEG_SUMMARY"
      && row.section_id === firstDescent().section_id && row.phase === "CRUISE"
    ))!;
    expect(findCruiseRow()).toBeDefined();
    expect(firstDescent().from_name).toBe("EOC");
    // Use an exact, readable manual value on both sides of the boundary.
    const cruiseRecalculation = page.waitForResponse(response => (
      response.url().endsWith("/api/project/recalculate") && response.ok()
    ));
    const cruiseInput = page.locator(`.nav-log-table tr[data-row-sequence="${findCruiseRow().sequence}"]`)
      .getByLabel(/手動気温$/);
    await cruiseInput.fill("10");
    await cruiseInput.blur();
    state = await (await cruiseRecalculation).json() as WebState;
    const cruiseRow = findCruiseRow();
    const cruiseTemperature = Number(cruiseRow.toat.effective_value);
    expect(cruiseTemperature).toBe(10);
    const sourceSectionId = firstDescent().section_id;
    const rowLocator = () => page.locator(`.nav-log-table tr[data-row-sequence="${descentRow().sequence}"]`);
    await expect(rowLocator().getByLabel(/手動気温$/)).toBeVisible();
    await expect(rowLocator().getByLabel(/手動気温$/)).toHaveAttribute("placeholder", descentRow().toat.text!);

    for (const temperature of [cruiseTemperature, cruiseTemperature - 5]) {
      const recalculation = page.waitForResponse(response => (
        response.url().endsWith("/api/project/recalculate") && response.ok()
      ));
      const temperatureInput = rowLocator().getByLabel(/手動気温$/);
      await temperatureInput.fill(String(temperature));
      await temperatureInput.blur();
      const response = await recalculation;
      state = await response.json() as WebState;
      expect(firstDescent().section_id).toBe(sourceSectionId);
      expect(firstDescent().from_name).toBe("EOC");
      expect(firstDescent().temperature_c.manual_override).toBe(temperature);
      expect(descentRow().toat).toMatchObject({
        state: "DISPLAY_VALUE", effective_value: temperature, manual: true,
      });
      expect(state.outcome!.display_rows.find(row => row.sequence === cruiseRow.sequence)?.toat)
        .toEqual(cruiseRow.toat);
      await expect(rowLocator().getByLabel(/手動気温$/)).toHaveValue(String(temperature));
      for (const field of ["wind", "wca", "mh", "gs"] as const) {
        expect(descentRow()[field].state).toBe("DISPLAY_VALUE");
      }
      const inherited = state.outcome!.display_rows.filter(row => (
        row.row_type === "CALCULATION_ZONE" && row.toat.state === "INHERIT"
      ));
      expect(inherited.length).toBeGreaterThan(0);
      for (const row of inherited) {
        const element = page.locator(`.nav-log-table tr[data-row-sequence="${row.sequence}"]`);
        await expect(element.getByLabel(/手動気温$/)).toHaveCount(0);
      }
      await page.locator(".nav-log-section").scrollIntoViewIfNeeded();
      await page.screenshot({
        path: `/tmp/autonavlog-issue225-${width}-${temperature === cruiseTemperature ? "equal" : "different"}.png`,
      });
    }
  });
}

test("EOC wind edit updates the DESCENT basis Leg common wind", async ({ page }) => {
  await page.goto("/");
  await calculateNavLog(page, { backtrackedEoc: true });

  const calculated = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error(`state request failed: ${response.status}`);
    return await response.json() as WebState;
  });
  const eocWindRow = calculated.outcome?.display_rows.find((row) => (
    row.row_type === "CALCULATION_ZONE"
    && row.phase === "DESCENT"
    && row.section_id !== null
    && row.wind_source_section_id !== null
    && row.section_id !== row.wind_source_section_id
  ));
  expect(eocWindRow).toBeDefined();
  const sourceSectionId = eocWindRow!.section_id!;
  const windSourceSectionId = eocWindRow!.wind_source_section_id!;
  expect(
    calculated.project?.sections.find((section) => section.id === windSourceSectionId)?.phase,
  ).toBe("DESCENT");

  const eocRow = page.locator(
    `.nav-log-table tr[data-row-sequence="${eocWindRow!.sequence}"]`,
  );
  const windDirection = eocRow.getByLabel(/手動風向$/);
  const windSpeed = eocRow.getByLabel(/手動風速$/);
  // Both display modes represent 230 degrees exactly.
  await windDirection.fill("230");
  await windDirection.blur();
  const recalculatedResponse = page.waitForResponse(response => {
    if (!response.url().endsWith("/api/project/recalculate") || !response.ok()) return false;
    const payload = response.request().postDataJSON() as UpdateProjectInput;
    return payload.sections?.some(section => section.section_id === windSourceSectionId
      && section.manual_wind_direction_deg === 230 && section.manual_wind_speed_kt === 8) ?? false;
  });
  await windSpeed.fill("8");
  await windSpeed.blur();
  const response = await recalculatedResponse;
  const payload = response.request().postDataJSON() as UpdateProjectInput;
  expect(
    payload.sections?.find(section => section.section_id === sourceSectionId)?.manual_wind_by_phase?.DESCENT,
  ).toBeUndefined();

  await expect(windDirection).toHaveValue("230");
  await expect(windSpeed).toHaveValue("8");
  const updated = await response.json() as WebState;
  const descentResults = updated.outcome?.sections.filter((section) => section.phase === "DESCENT");
  expect(descentResults?.length).toBeGreaterThan(1);
  for (const section of descentResults ?? []) {
    expect(section.wind_direction_deg_from.manual_override).toBe(230);
    expect(section.wind_speed_kt.manual_override).toBe(8);
  }
  await page.screenshot({
    path: process.env.AUTONAVLOG_QA_SCREENSHOT
      ?? "/tmp/autonavlog-eoc-common-wind.png",
    fullPage: false,
  });
});

test("stale automatic recalculation cannot overwrite newer planning inputs", async ({ page }) => {
  await page.goto("/");
  await calculateNavLog(page);

  let releaseFirstResponse = () => {};
  let markFirstResponseReady = () => {};
  const firstResponseReady = new Promise<void>((resolve) => {
    markFirstResponseReady = resolve;
  });
  const firstResponseReleased = new Promise<void>((resolve) => {
    releaseFirstResponse = resolve;
  });
  const recalculationBodies: Array<Record<string, unknown>> = [];
  await page.route("**/api/project/recalculate", async (route) => {
    recalculationBodies.push(route.request().postDataJSON() as Record<string, unknown>);
    if (recalculationBodies.length === 1) {
      const response = await route.fetch();
      markFirstResponseReady();
      await firstResponseReleased;
      await route.fulfill({ response });
      return;
    }
    await route.continue();
  });

  const altitude = page.locator(".nav-log-table").getByLabel(/計画高度$/).first();
  await altitude.fill("5500");
  await firstResponseReady;
  const fuel = page.getByLabel("FUEL gal");
  await fuel.fill("77");
  const latestResponse = page.waitForResponse((response) => {
    if (
      !response.url().endsWith("/api/project/recalculate") ||
      !response.ok()
    ) {
      return false;
    }
    const body = response.request().postDataJSON() as Record<string, unknown>;
    return body.total_usable_fuel_gal === 77;
  });
  releaseFirstResponse();
  await latestResponse;

  await expect(page.getByText("自動再計算しました。", { exact: true })).toBeVisible();
  await expect(fuel).toHaveValue("77");
  await expect(altitude).toHaveValue("5500");
  expect(recalculationBodies).toHaveLength(2);
  expect(recalculationBodies[1]?.total_usable_fuel_gal).toBe(77);
});

test("calculated mobile layout has no body overflow", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await enterImportWorkflow(page);
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();

  await calculateNavLog(page);

  await expect(page.locator(".status-rail")).toBeVisible();
  await expect(page.getByRole("heading", { name: "NAV LOG", exact: true })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({
    path: testInfo.outputPath("implementation-mobile.png"),
    fullPage: true,
  });
});

test("KMZ document selection modal moves and traps focus", async ({ page }) => {
  await page.goto("/");
  await enterImportWorkflow(page);
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
  await page.locator("#route-file").setInputFiles({
    name: "multiple.kmz",
    mimeType: "application/vnd.google-earth.kmz",
    buffer: multiDocumentKmz,
  });

  const dialog = page.getByRole("dialog", { name: "KMZ内のKMLを選択" });
  const documentSelect = dialog.getByLabel("KML文書");
  await expect(dialog).toBeVisible();
  await expect(documentSelect).toBeFocused();
  for (let index = 0; index < 5; index += 1) {
    await page.keyboard.press("Tab");
    await expect(dialog.locator(":focus")).toHaveCount(1);
  }

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("grouped LineStrings require an explicit route candidate selection", async ({ page }) => {
  await page.goto("/");
  await enterImportWorkflow(page);
  await page.getByRole("button", { name: "Google Earth からペースト", exact: true }).click();
  const paste = page.getByRole("dialog", { name: "KML/XMLを貼り付け" });
  await paste.getByRole("textbox").fill(twoConnectedRouteCandidatesKml);
  await paste.getByRole("button", { name: "貼付KMLを読み込む" }).click();
  await expect(paste).toBeHidden();
  const chooser = page.getByRole("dialog", { name: "経路選択", exact: true });
  const select = chooser.getByRole("combobox");
  const adopt = chooser.getByRole("button", { name: "KMLを取り込む", exact: true });
  await expect(select).toHaveValue("");
  await expect(adopt).toBeDisabled();
  await expect(select.locator("option")).toHaveCount(3);
  await expect(select.locator("option").first()).toHaveText("経路を選択してください");
  await expect(select.locator("option").nth(1)).toContainText("4点");
  await expect(select.locator("option").nth(2)).toContainText("3点");
  for (const width of [1100, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const container = await chooser.boundingBox();
    const field = await select.boundingBox();
    if (!container || !field) throw new Error("Required route selection is missing");
    expect(field.x + field.width).toBeLessThanOrEqual(container.x + container.width + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  }
  await select.selectOption("connected_lines:0");
  await expect(adopt).toBeEnabled();
  await select.selectOption("");
  await expect(adopt).toBeDisabled();
  await select.selectOption("connected_lines:1");
  await adopt.click();
  await expect(chooser).toBeHidden();
  const strip = page.getByRole("list", { name: "経路リスト" });
  await expect(strip.locator("li")).toHaveCount(3);
  await expect(strip.locator("li").first()).toContainText("RJFO");
  await expect(strip.locator("li").last()).toContainText("RJFM");
  await expect(page.getByLabel("DATE", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("地図とKML記載順を確認しました")).toHaveCount(0);
  const confirmed = page.waitForRequest(request => request.url().endsWith("/api/route/confirm") && request.method() === "POST");
  await page.getByRole("button", { name: "経路を確定", exact: true }).click();
  const payload = (await confirmed).postDataJSON();
  expect(payload).toMatchObject({ candidate_kind: "map", route_use_confirmed: true });
  expect(payload.map_points).toHaveLength(3);
  await expect(routeEndpoint(page, "FROM")).toHaveAttribute("title", /^RJFO\b/);
  await expect(routeEndpoint(page, "TO")).toHaveText(/RJFM/);
});

test("same-named grouped routes remain distinguishable in the selector", async ({ page }) => {
  await page.goto("/");
  await enterImportWorkflow(page);
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Google Earth からペースト" }).click();
  const dialog = page.getByRole("dialog", { name: "KML/XMLを貼り付け" });
  await dialog.getByRole("textbox").fill(sameNamedConnectedRouteCandidatesKml);
  await dialog.getByRole("button", { name: "貼付KMLを読み込む" }).click();
  await expect(dialog).toBeHidden();

  const candidateSelect = page.getByRole("dialog", { name: "経路選択", exact: true }).getByRole("combobox");
  await expect(candidateSelect).toHaveValue("");
  const options = candidateSelect.locator("option");
  await expect(options).toHaveCount(3);
  await expect(options.nth(1)).toContainText(
    "Duplicate routes / Outbound / Route · 3点",
  );
  await expect(options.nth(2)).toContainText(
    "Duplicate routes / Inbound / Route · 3点",
  );
  expect(await options.nth(1).textContent()).not.toBe(await options.nth(2).textContent());
});

test("file picker, drop, and KMZ use the same grouped-route candidate flow", async ({ page }) => {
  await page.goto("/");
  await enterImportWorkflow(page);
  page.on("dialog", dialog => { void dialog.accept(); });
  const chooser = page.getByRole("dialog", { name: "経路選択", exact: true });
  const candidateSelect = chooser.getByRole("combobox");
  const strip = page.getByRole("list", { name: "経路リスト" });
  let expectedDraft: unknown;
  for (const transport of ["picker", "drop", "kmz"]) {
    if (transport === "drop") {
      const dataTransfer = await page.evaluateHandle(kmlText => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([kmlText], "dropped-grouped-routes.kml", { type: "application/vnd.google-earth.kml+xml" }));
        return transfer;
      }, twoConnectedRouteCandidatesKml);
      await page.locator(".drop-zone").dispatchEvent("drop", { dataTransfer });
      await dataTransfer.dispose();
    } else {
      await page.locator("#route-file").setInputFiles({
        name: transport === "kmz" ? "grouped-routes.kmz" : "grouped-routes.kml",
        mimeType: transport === "kmz" ? "application/vnd.google-earth.kmz" : "application/vnd.google-earth.kml+xml",
        buffer: transport === "kmz" ? twoConnectedRouteCandidatesKmz : Buffer.from(twoConnectedRouteCandidatesKml),
      });
    }
    await expect(chooser).toBeVisible();
    await expect(candidateSelect).toHaveValue("");
    await expect(candidateSelect.locator("option")).toHaveCount(3);
    await expect(candidateSelect.locator("option").nth(1)).toContainText("4点");
    await candidateSelect.selectOption("connected_lines:0");
    await chooser.getByRole("button", { name: "KMLを取り込む", exact: true }).click();
    await expect(chooser).toBeHidden();
    await expect(strip.locator("li")).toHaveCount(4);
    await expect(strip.locator("li").first()).toContainText("RJFM");
    await expect(strip.locator("li").last()).toContainText("RJFO");
    await expect(page.locator("#route-file")).toBeEnabled();
    const draft = await page.evaluate(() => JSON.parse(sessionStorage.getItem("autonavlog.working-session.v1")!).mapRouteDraft);
    if (expectedDraft) expect(draft).toEqual(expectedDraft);
    expectedDraft = draft;
  }
  await confirmImportedDraft(page);
  await expect(routeEndpoint(page, "FROM")).toHaveAttribute("title", /^RJFM\b/);
  await expect(routeEndpoint(page, "TO")).toHaveText(/RJFO/);
});

test("KML endpoints automatically determine read-only FROM and TO", async ({ page }) => {
  await page.goto("/");
  await enterImportWorkflow(page);
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Google Earth からペースト" }).click();
  const dialog = page.getByRole("dialog", { name: "KML/XMLを貼り付け" });
  await dialog.getByRole("textbox").fill(kmlFromRjfk);
  await dialog.getByRole("button", { name: "貼付KMLを読み込む" }).click();
  await expect(dialog).toBeHidden();

  await confirmImportedDraft(page);
  await expect(routeEndpoint(page, "FROM")).toHaveAttribute("title", /^RJFK\b/);
  await expect(routeEndpoint(page, "TO")).toHaveText("RJFO");
  await expect(page.locator(".timeline-node").filter({ has: page.locator(".timeline-node-kind", { hasText: /^(FROM|TO)$/ }) }).locator(".route-name-edit")).toHaveCount(0);
});

test("RUN UP, nose fairing, and A/C choices persist after save and reload", async ({ page }) => {
  await page.goto("/");
  await importKmlCandidate(page);
  await confirmImportedDraft(page);

  const runUp = page.getByLabel("RUN UP あり");
  const noseFairing = page.getByLabel("ノーズフェアリング (OFF -10 kt)");
  const airConditioning = page.getByLabel("A/C ON (巡航速度 -2 kt)");
  await expect(runUp).toBeChecked();
  await expect(noseFairing).not.toBeChecked();
  await expect(airConditioning).toBeChecked();

  for (const width of [1100, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const [runUpBox, noseFairingBox, airConditioningBox] = await Promise.all([
      runUp.boundingBox(),
      noseFairing.boundingBox(),
      airConditioning.boundingBox(),
    ]);
    if (!runUpBox || !noseFairingBox || !airConditioningBox) {
      throw new Error(`Fuel option layout is missing at ${width}px`);
    }
    expect(noseFairingBox.y).toBeGreaterThanOrEqual(runUpBox.y + runUpBox.height - 1);
    expect(airConditioningBox.x).toBeGreaterThanOrEqual(runUpBox.x + runUpBox.width - 1);
    expect(Math.abs(airConditioningBox.y - runUpBox.y)).toBeLessThanOrEqual(1);
  }

  await runUp.uncheck();
  await noseFairing.check();
  await airConditioning.uncheck();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("プロジェクトを保存しました。", { exact: true })).toBeVisible();

  const state = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    return await response.json() as WebState;
  });
  expect(state.project?.run_up_included).toBe(false);
  expect(state.project?.nose_fairing_enabled).toBe(true);
  expect(state.project?.air_conditioning_enabled).toBe(false);

  const routeAltitudes = page.locator(
    ".timeline-stop:not([data-node-role=VISUAL_REPORTING_POINT]) .table-number-input",
  );
  await expect(routeAltitudes).toHaveCount(3);
  const altitudeSaved = page.waitForResponse((response) => {
    if (!response.url().endsWith("/api/project") || !response.ok()) return false;
    const body = response.request().postDataJSON() as {
      sections?: Array<{ phase: string; planned_altitude_ft_msl: number }>;
    };
    const editableSections = body.sections?.filter(
      (section) => section.phase !== "VISUAL_ARRIVAL",
    );
    return Boolean(
      editableSections?.length
      && editableSections.every((section) => section.planned_altitude_ft_msl === 4500),
    );
  });
  for (let index = 0; index < await routeAltitudes.count(); index += 1) {
    await routeAltitudes.nth(index).fill("4500");
  }
  await altitudeSaved;

  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("プロジェクトを保存しました。", { exact: true })).toBeVisible();
  await page.reload();
  await expect(runUp).not.toBeChecked();
  await expect(noseFairing).toBeChecked();
  await expect(airConditioning).not.toBeChecked();
});

test("500 and 1000 fpm descent rates recalculate, render, and persist", async ({ page }) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    // observeLegacyMigration explicitly treats this optional endpoint's 404 as
    // migration disabled. Do not hide any other missing resources or errors.
    const optionalMigrationUnavailable = message.location().url.endsWith("/api/account-link")
      && message.text().includes("404 (Not Found)");
    if (message.type() === "error" && !optionalMigrationUnavailable) consoleErrors.push(message.text());
  });
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.goto("/");
  await calculateNavLog(page, { ftd: true });

  const rateGroup = page.getByRole("group", { name: "降下率" });
  const standardRate = page.getByRole("radio", { name: /500 fpm/ });
  const fastRate = page.getByRole("radio", { name: /1000 fpm/ });
  await expect(rateGroup).toBeVisible();
  await expect(standardRate).toBeChecked();
  await expect(fastRate).not.toBeChecked();
  await expect(page.getByText("標準計画値は500 fpmです。", { exact: true })).toHaveCount(0);

  const assertWorkflowLayout = async (width: 1100 | 1440) => {
    await page.setViewportSize({ width, height: 900 });
    const [inputBox, routeBox, statusBox, groupBox] = await Promise.all([
      page.locator(".input-rail").boundingBox(),
      page.locator(".route-workspace").boundingBox(),
      page.locator(".status-rail").boundingBox(),
      rateGroup.boundingBox(),
    ]);
    if (!inputBox || !routeBox || !statusBox || !groupBox) {
      throw new Error(`Descent-rate workflow layout is missing at ${width}px`);
    }
    expect(groupBox.x).toBeGreaterThanOrEqual(inputBox.x);
    expect(groupBox.x + groupBox.width).toBeLessThanOrEqual(inputBox.x + inputBox.width);
    const map = (await page.locator(".map-frame").boundingBox())!;
    const pane = (await page.locator(".planning-pane").boundingBox())!;
    expect(pane.x).toBeGreaterThanOrEqual(map.x + map.width - 1);
    expect(Math.abs(map.y - pane.y)).toBeLessThanOrEqual(1);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(1);
  };

  await assertWorkflowLayout(1100);
  await assertWorkflowLayout(1440);
  await page.setViewportSize({ width: 1100, height: 900 });
  await fastRate.check();
  await expect(fastRate).toBeChecked();
  await expect(standardRate).not.toBeChecked();
  await expect(page.getByText("標準計画値は500 fpmです。", { exact: true })).toHaveCount(0);
  await page.getByLabel("気象モード").selectOption("FTD");

  await page.locator(".status-actions .primary-button").click();
  await expect(page.getByLabel("計算済みNAV LOG")).toBeVisible();
  await expect(page.getByText("計算結果 1000 fpm", { exact: true })).toHaveCount(0);
  await standardRate.check();
  await expect(page.getByLabel("計算済みNAV LOG")).toBeVisible();
  await expect(page.getByText("計算結果 1000 fpm", { exact: true })).toHaveCount(0);
  await expect(page.getByText("計算結果 500 fpm", { exact: true })).toHaveCount(0);
  await fastRate.check();
  const calculatedState = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    return await response.json() as WebState;
  });
  expect(calculatedState.project?.descent_rate_fpm).toBe(1000);
  const calculatedDescent = calculatedState.outcome?.sections.find(
    (section) => section.phase === "DESCENT",
  );
  expect(calculatedDescent?.performance_metadata.descent_rate_fpm).toBe(1000);

  const [statusBox, navLogBox] = await Promise.all([
    page.locator(".status-rail").boundingBox(),
    page.getByLabel("計算済みNAV LOG").boundingBox(),
  ]);
  if (!statusBox || !navLogBox) {
    throw new Error("Calculated workflow regions are missing at 1100px");
  }
  expect(navLogBox.y).toBeGreaterThanOrEqual(statusBox.y + statusBox.height - 1);

  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("プロジェクトを保存しました。", { exact: true })).toBeVisible();
  await page.reload();
  await expect(fastRate).toBeChecked();
  await expect(page.getByLabel("計算済みNAV LOG")).toBeVisible();
  await expect(page.getByText("計算結果 1000 fpm", { exact: true })).toHaveCount(0);
  expect(pageErrors).toEqual([]);
  expect(
    consoleErrors.filter((message) => !message.includes("401 (Unauthorized)")),
  ).toEqual([]);
});


test("Issue 129 preserves one imported 小丸 route node after browser confirmation and reload", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Google Earth からペースト" }).click();
  const dialog = page.getByRole("dialog", { name: "KML/XMLを貼り付け" });
  await dialog.getByRole("textbox").fill(issue129OmaruPointKml);
  await dialog.getByRole("button", { name: "貼付KMLを読み込む" }).click();
  await expect(dialog).toBeHidden();
  await expectImportedDraft(page, "connected_lines:0");
  await confirmImportedDraft(page);

  const state = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    return await response.json() as WebState;
  });
  expect(state.project?.route_nodes.map((node) => node.name)).toEqual(["RJFM", "UMK", "OMARU", "RJFO"]);
  const omaru = state.project?.route_nodes[2];
  expect(omaru).toMatchObject({
    name: "OMARU",
    name_source: "GENERATED",
    latitude_deg: 32.16255070087476,
    longitude_deg: 131.47036916946163,
  });

  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("プロジェクトを保存しました。", { exact: true })).toBeVisible();
  await page.reload();
  const restored = await page.evaluate(async () => {
    const response = await fetch("/api/state");
    return await response.json() as WebState;
  });
  expect(restored.project?.route_nodes.map((node) => node.name)).toEqual(["RJFM", "UMK", "OMARU", "RJFO"]);
});

test("Japanese TAF states distinguish missing data from failed acquisition without changing navigation", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await calculateNavLog(page, { ftd: true });
  const state: WebState = await page.evaluate(async () => (await fetch("/api/state")).json());
  expect(state.outcome).not.toBeNull();
  expect(state.destinationWind).not.toBeNull();
  const navigationCells = page.locator(".nav-log-table [data-display-text]");
  const navigation = await navigationCells.evaluateAll(cells => cells.map(cell => cell.getAttribute("data-display-text")));
  const cases = [
    ["TAF_FETCH_FAILED", "取得失敗（通信・応答エラー）"],
    ["TAF_FETCH_TIMEOUT", "取得失敗（タイムアウト）"],
    ["TAF_FETCH_CAPACITY_UNAVAILABLE", "取得できません（混雑中）"],
    ["TAF_PROXY_NOT_CONFIGURED", "取得先が未設定です"],
    ["TAF_UNAVAILABLE", "対象空港のTAFがありません"],
    ["TAF_TIME_OUT_OF_RANGE", "到着予定時刻の予報を確認できません"],
    ["TAF_WIND_UNAVAILABLE", "風の予報を確認できません"],
    ["DESTINATION_ICAO_INVALID", "空港識別符号を確認してください"],
    ["UNKNOWN_FUTURE_REASON", "風の予報を利用できません"],
    [null, "風の予報を利用できません"],
  ] as const;
  for (const [reason, label] of cases) {
    await page.route("**/api/application-session", async route => {
      const bootstrap = await (await route.fetch()).json();
      await route.fulfill({ json: { ...bootstrap, state: { ...state,
        destinationWind: { ...state.destinationWind, availability: "UNAVAILABLE",
          wind_speed_kt: null, wind_direction_deg_from: null, reason_code: reason },
      } } });
    }, { times: 1 });
    await page.reload();
    const summary = page.getByRole("region", { name: "目的地空港の風予報" });
    await expect(summary.locator("strong")).toHaveText(`目的地風: ${label}`);
    await expect(summary).not.toContainText("到着区間の計算はCALMです。");
    await expect.poll(() => navigationCells.evaluateAll(cells => cells.map(cell => cell.getAttribute("data-display-text")))).toEqual(navigation);
    if (reason === "TAF_TIME_OUT_OF_RANGE") {
      for (const width of [390, 1100, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await summary.scrollIntoViewIfNeeded();
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
        await page.screenshot({ path: testInfo.outputPath(`taf-${width}.png`) });
      }
    }
  }
});

test("Japanese startup and import errors preserve retry and editable input", async ({ page }) => {
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/application-session", async route => {
    await waiting;
    await route.abort();
  }, { times: 1 });
  await page.goto("/");
  await expect(page.getByText("NavMateを起動しています", { exact: true })).toBeVisible();
  release();
  await expect(page.getByRole("alert")).toContainText("サーバーに接続できませんでした。再試行してください。");
  await page.getByRole("button", { name: "起動を再試行" }).click();
  await expect(page.getByRole("button", { name: "新規", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Google Earth からペースト", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "KML/XMLを貼り付け" });
  await dialog.getByRole("textbox").fill("not a KML document");
  await dialog.getByRole("button", { name: "貼付KMLを読み込む" }).click();
  await expect(dialog).toContainText("貼り付けたテキストはKMLドキュメントではありません。");
  await expect(dialog.getByRole("textbox")).toHaveValue("not a KML document");
  await dialog.getByRole("textbox").fill(kml);
  await dialog.getByRole("button", { name: "貼付KMLを読み込む" }).click();
  await expect(dialog).toBeHidden();
  await expectImportedDraft(page);
});

for (const width of [1100, 1440]) {
  test(`Forecast identity and informational GSM fallback retain workflow order at ${width}px`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/");
    await expect(page).toHaveTitle(/NavMate/);
    await calculateNavLog(page, { ftd: true });
    await expect(page.getByLabel("使用Forecast")).toHaveText("FTD固定気象");
    await page.getByLabel("気象モード").selectOption("FORECAST");
    await expect(page.getByLabel("使用Forecast")).toHaveText("FTD固定気象");
    await page.getByLabel("気象モード").selectOption("FTD");
    const recalculate = page.getByRole("button", { name: "NAV LOGを再計算", exact: true });
    await recalculate.click();
    await expect(recalculate).toBeEnabled();
    await expect(page.getByRole("note", { name: "Forecast切替理由" })).toHaveCount(0);
    const state = await page.evaluate(async () => (await fetch("/api/state")).json()) as WebState;
    // The selection policy is tested through Python and Local weather acceptance.
    // This renderer contract deliberately supplies a successful GSM result.
    for (const project of [state.project, state.workingRecovery.project,
      state.workingRecovery.last_calculation?.project]) {
      if (project) Object.assign(project, { weather_mode: "FORECAST", ftd_weather: null,
        selected_forecast_model: "GSM", selected_forecast_run_id: "20260915000000" });
    }
    for (const outcome of [state.outcome, state.workingRecovery.outcome,
      state.workingRecovery.last_calculation?.outcome]) {
      if (outcome) Object.assign(outcome, { selected_forecast_model: "GSM",
        selected_forecast_run_id: "20260915000000", forecast_provenance: {
          model: "GSM", forecast_run_id: "20260915000000", fallback: true,
          fallback_from: "MSM", coverage_reason_codes: ["ALTITUDE_OUTSIDE_HGT_RANGE"],
        } });
    }
    state.outcome!.rjfm_departure_guidance = rjfmDepartureGuidanceFixture;
    state.readiness.calculationIsCurrent = true;
    await page.route("**/api/application-session", async route => {
      const bootstrap = await (await route.fetch()).json();
      await route.fulfill({ json: { ...bootstrap, state } });
    }, { times: 1 });
    await page.reload();
    await expect(page.getByLabel("使用Forecast")).toHaveText("Forecast: GSM / Run: 20260915000000");
    const note = page.getByRole("note", { name: "Forecast切替理由" });
    await expect(note).toHaveText(
      "GSM日本域を使用しています。MSMでは今回の経路・時刻・高度に必要な予報範囲を満たせないため、 "
      + "NAV LOG全体をGSMで計算しました。 理由: 必要高度が予報の高度範囲外",
    );
    await expect(page.locator(".issue-item", { hasText: "GSM" })).toHaveCount(0);
    const boxes = await Promise.all([".input-rail", ".route-workspace", ".status-rail", ".nav-log-section"]
      .map(selector => page.locator(selector).boundingBox()));
    expect(boxes.every(Boolean)).toBe(true);
    await expectPlanningLayout(page, width);
    const guidance = await page.locator(".rjfm-guidance").first().boundingBox();
    expect(guidance).not.toBeNull();
    const fuel = await page.locator(".fuel-plan-section").boundingBox();
    expect(fuel).not.toBeNull();
    expect(guidance!.y).toBeGreaterThanOrEqual(fuel!.y + fuel!.height - 1);
    await expect(page.locator("vite-error-overlay")).toHaveCount(0);
    expect(errors).toEqual([]);
    await note.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath(`issue161-forecast-${width}.png`) });
  });
}
