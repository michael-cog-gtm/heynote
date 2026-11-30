import { test, expect } from "@playwright/test";
import { HeynotePage } from "./test-utils.js";

/** @type HeynotePage */
let heynotePage

test.beforeEach(async ({ page }) => {
    heynotePage = new HeynotePage(page)
});


test("test open settings dialog", async ({ page }) => {
    await heynotePage.goto()
    await page.locator("css=.status-block.settings").click()
    await expect(page.locator("css=.overlay .settings .dialog")).toBeVisible()
})

test("test close settings dialog", async ({ page }) => {
    await heynotePage.goto()
    await page.locator("css=.status-block.settings").click()
    await page.locator("css=.overlay .settings .dialog .bottom-bar .close").click()
    await expect(page.locator("css=.overlay .settings .dialog")).not.toBeVisible()
})

test("test close settings dialog with escape", async ({ page }) => {
    await heynotePage.goto()
    await page.locator("css=.status-block.settings").click()
    await page.locator("body").press("Escape")
    await expect(page.locator("css=.overlay .settings .dialog")).not.toBeVisible()
})

test("test change line gutter setting", async ({ page }) => {
    await heynotePage.goto()
    await expect(page.locator("css=.cm-lineNumbers")).toBeVisible()
    await page.locator("css=.status-block.settings").click()
    await page.locator("css=.overlay .settings .dialog .sidebar li.tab-appearance").click()
    await expect(page.locator("css=.settings .tab-content.tab-appearance")).toBeVisible()
    await page.getByLabel("Show line numbers").click()
    await expect(page.locator("css=.cm-lineNumbers")).toBeHidden()
    expect((await heynotePage.getStoredSettings()).showLineNumberGutter).toBe(false)
    await page.getByLabel("Show line numbers").click()
    await expect(page.locator("css=.cm-lineNumbers")).toBeVisible()
    expect((await heynotePage.getStoredSettings()).showLineNumberGutter).toBe(true)
})

test("test load editor without fold gutter", async({ page }) => {
    await page.addInitScript(() => {
        localStorage.setItem("settings", JSON.stringify({showFoldGutter:false}))
    })
    await heynotePage.goto()
    await page.locator("body").pressSequentially("hejsan")
    await expect.poll(async () => heynotePage.getBlockContent(0)).toBe("hejsan")
    await expect(page.locator(".cm-foldGutter")).toHaveCount(0)
})

test("settings categories are keyboard reachable with Tab, Enter, Space, and arrow keys", async ({ page }) => {
    await heynotePage.goto()
    await page.locator("css=.status-block.settings").click()
    await expect(page.locator("css=.overlay .settings .dialog")).toBeVisible()

    // Initial focus lands on the active General category button
    const generalTab = page.locator(".settings .sidebar li.tab-general button[role='tab']")
    const editingTab = page.locator(".settings .sidebar li.tab-editing button[role='tab']")
    const appearanceTab = page.locator(".settings .sidebar li.tab-appearance button[role='tab']")
    const keyBindingsTab = page.locator(".settings .sidebar li.tab-keyboard-bindings button[role='tab']")
    const updatesTab = page.locator(".settings .sidebar li.tab-updates button[role='tab']")

    await expect(generalTab).toBeFocused()
    await expect(generalTab).toHaveAttribute("aria-selected", "true")

    // Tab + Enter switches to Editing
    await page.keyboard.press("Tab")
    await expect(editingTab).toBeFocused()
    await page.keyboard.press("Enter")
    await expect(editingTab).toHaveAttribute("aria-selected", "true")
    await expect(page.locator(".settings .tab-content.tab-editing")).toBeVisible()

    // Tab + Space switches to Appearance
    await page.keyboard.press("Tab")
    await expect(appearanceTab).toBeFocused()
    await page.keyboard.press("Space")
    await expect(appearanceTab).toHaveAttribute("aria-selected", "true")
    await expect(page.locator(".settings .tab-content.tab-appearance")).toBeVisible()

    // ArrowDown / ArrowUp / Home / End navigate categories
    await page.keyboard.press("ArrowDown")
    await expect(keyBindingsTab).toBeFocused()
    await expect(page.locator(".settings .tab-content.tab-keyboard-bindings")).toBeVisible()

    await page.keyboard.press("End")
    await expect(updatesTab).toBeFocused()
    await expect(page.locator(".settings .tab-content.tab-updates")).toBeVisible()

    await page.keyboard.press("ArrowDown")
    await expect(generalTab).toBeFocused()
    await expect(generalTab).toHaveAttribute("aria-selected", "true")
    await expect(page.locator(".settings .tab-content.tab-general")).toHaveClass(/active/)

    await page.keyboard.press("ArrowUp")
    await expect(updatesTab).toBeFocused()
    await expect(page.locator(".settings .tab-content.tab-updates")).toBeVisible()

    await page.keyboard.press("Home")
    await expect(generalTab).toBeFocused()
    await expect(generalTab).toHaveAttribute("aria-selected", "true")
    await expect(page.locator(".settings .tab-content.tab-general")).toHaveClass(/active/)
})

test("Tab and Shift+Tab stay trapped inside the Settings dialog", async ({ page }) => {
    await heynotePage.goto()
    await page.locator("css=.status-block.settings").click()
    const dialog = page.locator(".overlay .settings .dialog")
    await expect(dialog).toBeVisible()

    const generalTab = page.locator(".settings .sidebar li.tab-general button[role='tab']")
    const closeButton = page.locator(".settings .bottom-bar .close")

    await expect(generalTab).toBeFocused()

    // Shift+Tab from first focusable element wraps to Close button
    await page.keyboard.press("Shift+Tab")
    await expect(closeButton).toBeFocused()

    // Tab from Close button wraps back to first focusable element
    await page.keyboard.press("Tab")
    await expect(generalTab).toBeFocused()

    // Tabbing repeatedly never leaves the Settings dialog
    for (let i = 0; i < 30; i += 1) {
        await page.keyboard.press("Tab")
        const isInsideDialog = await page.evaluate(() => {
            const dlg = document.querySelector(".overlay .settings .dialog")
            return !!dlg && dlg.contains(document.activeElement)
        })
        expect(isInsideDialog).toBe(true)
    }

    // Escape closes Settings and restores background interactivity
    await page.keyboard.press("Escape")
    await expect(dialog).not.toBeVisible()
    await expect(page.locator(".main-container")).not.toHaveAttribute("inert", "")
    await expect(page.locator(".status")).not.toHaveAttribute("inert", "")
})
