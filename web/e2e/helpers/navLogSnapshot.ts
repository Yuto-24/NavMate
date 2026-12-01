import type { Page } from "@playwright/test";

export function readNavLogWithoutSea(page: Page) {
  return page.locator(".nav-log-table").evaluate((table: HTMLTableElement) =>
    Array.from(table.rows, (row) => ({
      sequence: row.dataset.rowSequence,
      cells: Array.from(row.cells)
        .filter((cell) => !cell.classList.contains("nav-log-sea-cell"))
        .map((cell) => ({
          text: cell.innerText,
          controls: Array.from(
            cell.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input, select"),
            (control) => control instanceof HTMLInputElement ? control.value || control.placeholder : control.value,
          ),
        })),
    })),
  );
}
