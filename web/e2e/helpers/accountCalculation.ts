import { expect, type Page } from "@playwright/test";
import { calculatedRecord } from "./calculatedProject";
import { openProjectMenu } from "./header";
import { waitForSyncAccount } from "./sync-auth";

export async function openAccountCalculation(page: Page) {
  const record = calculatedRecord();
  const subject = await page.evaluate(async record => {
    const auth = (window as any).authTest;
    await auth.contexts.at(-1).repository.write(record, null, false);
    return auth.state().account?.displayName;
  }, record);
  await page.reload();
  if (subject) await waitForSyncAccount(page, subject);
  await openProjectMenu(page);
  await page.getByLabel("保存済み", { exact: true }).selectOption(record.id);
  await page.getByRole("button", { name: "保存済みプロジェクトを開く" }).click();
  await expect(page.locator(".nav-log-table")).toBeVisible();
}
