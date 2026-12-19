import { strictEqual, ok } from "node:assert";
import { expect, type Page } from "@playwright/test";

/** Issue #276: assert the paper column groups independently of the CSS selectors. */
export async function expectNavLogPaperGrid(page: Page) {
  const grid = await page.locator(".nav-log-table").evaluate((table) => {
    const headers = Array.from(table.querySelectorAll("thead th"));
    const cellStyle = (cell: Element) => {
      const style = getComputedStyle(cell);
      const box = cell.getBoundingClientRect();
      return {
        left: style.borderLeftWidth,
        right: style.borderRightWidth,
        rightStyle: style.borderRightStyle,
        bottom: style.borderBottomWidth,
        bottomStyle: style.borderBottomStyle,
        x: box.x,
        width: box.width,
      };
    };
    const style = getComputedStyle(table);
    return {
      top: style.borderTopWidth,
      left: style.borderLeftWidth,
      labels: headers.map((cell) => cell.textContent?.replace(/\s+/g, " ").trim()),
      headers: headers.map(cellStyle),
      rows: Array.from(table.querySelectorAll("tbody tr")).map((row) => ({
        type: row.getAttribute("data-row-type"),
        cells: Array.from(row.children).map(cellStyle),
      })),
    };
  });
  expect(grid.top).toBe("2px");
  expect(grid.left).toBe("2px");
  const groupEnds = new Set(["SEAft MSL", "TASkt", "MC", "MH", "ZONE / CUMETE min", "ETO", "ATE", "SECT / REMFUEL gal"]);
  // BR separates rendered header lines but is not a textContent character.
  const strong = grid.labels.map((label, index) => groupEnds.has(label ?? "") || index === grid.labels.length - 1);
  expect(strong.filter(Boolean)).toHaveLength(9);
  const from = grid.labels.indexOf("FROM");
  const rightWidth = (index: number) => index === from - 1 ? "0px" : strong[index] ? "2px" : "1px";
  for (const [index, header] of grid.headers.entries()) {
    const position = `thead[${index}]`;
    strictEqual(header.right, rightWidth(index), `${position}.right`);
    strictEqual(header.left, index === from && from > 0 ? "2px" : "0px", `${position}.left`);
    if (index !== from - 1) strictEqual(header.rightStyle, "solid", `${position}.rightStyle`);
    strictEqual(header.bottom, "2px", `${position}.bottom`);
    strictEqual(header.bottomStyle, "solid", `${position}.bottomStyle`);
  }
  expect(grid.rows.some((row) => row.type === "LEG_SEPARATOR")).toBe(true);
  expect(grid.rows.some((row) => row.type === "PHYSICAL_LEG_SUMMARY")).toBe(true);
  expect(grid.rows.some((row) => row.type === "CALCULATION_ZONE")).toBe(true);
  expect(grid.rows.some((row) => row.type === "DESTINATION_INFO")).toBe(true);
  for (const [rowIndex, row] of grid.rows.entries()) {
    strictEqual(row.cells.length, grid.headers.length, `tbody[${rowIndex}].length`);
    for (const [index, cell] of row.cells.entries()) {
      const position = `tbody[${rowIndex}][${index}]`;
      strictEqual(cell.right, rightWidth(index), `${position}.right`);
      strictEqual(cell.left, index === from && from > 0 ? "2px" : "0px", `${position}.left`);
      if (index !== from - 1) strictEqual(cell.rightStyle, "solid", `${position}.rightStyle`);
      const last = rowIndex === grid.rows.length - 1;
      strictEqual(cell.bottom, last ? "2px" : "1px", `${position}.bottom`);
      strictEqual(cell.bottomStyle, last ? "solid" : "dotted", `${position}.bottomStyle`);
      ok(Math.abs(cell.x - grid.headers[index].x) <= 1, `${position}.x ${cell.x} ≈ ${grid.headers[index].x}`);
      ok(Math.abs(cell.width - grid.headers[index].width) <= 1, `${position}.width ${cell.width} ≈ ${grid.headers[index].width}`);
    }
  }
}
