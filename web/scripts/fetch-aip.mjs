import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { chromium } from "@playwright/test"

const [directory, previous, cycle, ...codes] = process.argv.slice(2)
const label = (day) => new Date(day.replace(/(....)(..)(..)/, "$1-$2-$3"))
  .toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })

async function download(page, link, path) {
  const [file] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), link.click()])
  await file.saveAs(join(directory, path))
}

async function current(page) {
  const row = (name) => page.locator(`tr[data-file="${name}"]`)
  const enter = (name) => row(name).locator("a.name").click()
  const save = async (name, path = name) => {
    await row(name).locator("a.action-menu").click()
    await download(page, page.locator("a.action-download:visible"), path)
  }
  await enter("3_AIP(Shapefile, KML)")
  await save("Documents", "Documents.zip")
  await enter(cycle)
  for (const name of [`KML_${cycle}`, `Shapefile_${cycle}`]) {
    await save(name, name + ".zip")
  }
  await page.locator(".crumbhome a").click()
  await enter("1_AIP(PDF)")
  await enter(cycle)
  await save(`Check_list_${cycle}.pdf`)
  await save(`ENR_${cycle}.pdf`)
  await save("AD2_Combine", "AD2_Combine.zip")
}

async function history(page) {
  const active = label(cycle)
  await page.locator("tr").filter({ hasText: "AIP in force" })
    .filter({ hasText: active }).last().waitFor()
  await page.getByRole("link", { name: label(previous), exact: true }).first().click()
  const nav = page.frameLocator('frame[name="eAISNavigationBase"]')
    .frameLocator('frame[name="eAISNavigation"]')
  await nav.getByText("Effective " + label(previous).toUpperCase(), { exact: true }).waitFor()
  await nav.getByText("AD 2 AERODROMES", { exact: true }).click()
  await mkdir(join(directory, "old"))
  for (const code of codes) {
    const entry = nav.locator("a").filter({ hasText: new RegExp("^\\s*" + code + "\\s") })
    await entry.click()
    const link = nav.locator("a").filter({ hasText: new RegExp("AD 2 " + code + "\\b") })
    await download(page, link, "old/" + code + ".pdf")
    await new Promise((resolve) => setTimeout(resolve, 1600))
  }
}

async function fetchEditions(browser) {
  const context = await browser.newContext()
  const portal = await context.newPage()
  const text = (s) => portal.getByText(s, { exact: true }).first()
  await portal.goto("https://top.swim.mlit.go.jp/swim/login", { waitUntil: "networkidle" })
  if (new URL(portal.url()).origin !== "https://top.swim.mlit.go.jp") throw new Error()
  await portal.locator('input[type="email"]').fill(process.env.SWIM_ACCOUNT_ID)
  await portal.locator('input[type="password"]').fill(process.env.SWIM_PASSWORD)
  await text("ログイン").click()
  await text("利用サービス一覧").click()
  await portal.waitForURL("https://web.swim.mlit.go.jp/service/inuseservicelist")
  for (const [name, action] of [
    ["AIPファイルダウンロードサービス", current], ["AIP閲覧サービス", history],
  ]) {
    const [page] = await Promise.all([context.waitForEvent("page"), text(name).click()])
    await action(page)
    await page.close()
  }
}

let browser
try {
  browser = await chromium.launch()
  await fetchEditions(browser)
} catch {
  console.error("SWIM download failed. Details are hidden for confidentiality.")
  process.exitCode = 1
} finally {
  await browser?.close()
}
