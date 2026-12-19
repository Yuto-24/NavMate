import { expect, type Page } from "@playwright/test";

// The pane can scroll behind the pinned map and the whole workspace can leave the viewport.
export async function expectMobileMapBeforePane(page: Page) {
  const layout = await page.locator(".route-workspace > .map-frame").evaluate(map => {
    const pane = map.parentElement!.querySelector(".planning-pane")!;
    const frame = map.getBoundingClientRect();
    const controls = pane.getBoundingClientRect();
    const style = getComputedStyle(map);
    return {
      follows: Boolean(map.compareDocumentPosition(pane) & Node.DOCUMENT_POSITION_FOLLOWING),
      aligned: Math.abs(frame.left - controls.left) <= 1,
      beforePaneOrPinned: frame.bottom <= controls.top + 1 || frame.top <= parseFloat(style.top) + 1,
      position: style.position,
    };
  });
  expect(layout).toEqual({ follows: true, aligned: true, beforePaneOrPinned: true, position: "sticky" });
}

/** #416: map and controls form one workspace; NAV LOG remains below it. */
export async function expectPlanningLayout(page: Page, width: number) {
  const map = page.locator(".map-frame");
  const pane = page.locator(".planning-pane");
  await expect(map).toBeVisible();
  await expect(pane).toBeVisible();
  // Sample together: calculation may be smoothly scrolling to NAV LOG.
  const [m, p, r, n] = await page.evaluate(() =>
    [".map-frame", ".planning-pane", ".planning-pane .status-rail", ".nav-log-section"].map(selector => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height, latest: element.hasAttribute("data-latest") };
    }),
  );
  if (!m || !p) throw new Error("Planning workspace is missing");
  for (const box of [m, p]) {
    expect(box.width).toBeGreaterThan(0);
    expect(box.height).toBeGreaterThan(0);
  }
  if (width <= 700) await expectMobileMapBeforePane(page);
  else {
    expect(p.x).toBeGreaterThanOrEqual(m.x + m.width - 1);
    expect(Math.abs(p.y - m.y)).toBeLessThanOrEqual(1);
  }
  if (r?.latest && width <= 700) {
    expect(r.height).toBe(0);
    await expect(pane.locator(".planning-pane-footer")).toBeHidden();
  } else if (r && width <= 700) {
    expect(r.height).toBeGreaterThan(0);
    expect(r.y + r.height).toBeCloseTo(await page.evaluate(() => window.innerHeight), 0);
  } else if (r) {
    expect(r.y).toBeGreaterThanOrEqual(p.y - 1);
    expect(r.y + r.height).toBeLessThanOrEqual(p.y + p.height + 1);
  }
  if (n) expect(n.y).toBeGreaterThanOrEqual(Math.max(m.y + m.height, p.y + p.height) - 1);
}
