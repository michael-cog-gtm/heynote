import { test, expect } from "@playwright/test"
import { HeynotePage } from "./test-utils.js"

test("a stale browser tab cannot overwrite another tab's saved edits", async ({ page, context }) => {
    const firstTab = new HeynotePage(page)
    await firstTab.goto()

    const secondPage = await context.newPage()
    const secondTab = new HeynotePage(secondPage)
    await secondTab.goto()
    const noteKey = "heynote-library__scratch.txt"
    const storedNote = () => page.evaluate((key) => localStorage.getItem(key) ?? "", noteKey)

    await page.locator(".cm-content").pressSequentially("First tab's edit")
    await expect.poll(storedNote).toContain("First tab's edit")
    await page.locator(".cm-content").pressSequentially(", then another edit")
    await expect.poll(storedNote).toContain("First tab's edit, then another edit")

    await secondPage.locator(".cm-content").pressSequentially("Second tab's unsaved edit")
    await expect(secondPage.locator(".error-messages")).toContainText("changed in another tab")
    await expect(secondPage.locator(".cm-content")).toContainText("Second tab's unsaved edit")
    expect(await storedNote()).toContain("First tab's edit, then another edit")

    const canUnload = await secondPage.evaluate(() => window.dispatchEvent(
        new Event("beforeunload", { cancelable: true }),
    ))
    expect(canUnload).toBe(false)
    expect(await storedNote()).toContain("First tab's edit, then another edit")

    const reopened = new HeynotePage(await context.newPage())
    await reopened.goto()
    await expect(reopened.page.locator(".cm-content")).toContainText("First tab's edit, then another edit")
})
