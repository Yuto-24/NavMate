import type { Page } from "@playwright/test";

export function routeEndpoint(page: Page, kind: "FROM" | "TO") {
  return page.locator(".timeline-node")
    .filter({ has: page.locator(".timeline-node-kind", { hasText: kind }) })
    .locator(".route-name-display strong");
}
