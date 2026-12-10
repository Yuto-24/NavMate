import { expect, type Page } from "@playwright/test";

export async function expectCalculatedSea(page: Page) {
  const values = page.locator('.nav-log-table .nav-log-sea-cell:not([data-display-text=""])');
  await expect.poll(async () => {
    const cells = await values.allTextContents();
    return cells.length > 0 && cells.every(value => /^\d+\*?$/.test(value));
  }, { timeout: 90_000 }).toBe(true);
  await expect(page.getByRole("button", { name: "地形を再取得", exact: true })).toBeEnabled();
}
