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

test("selected settings category meets WCAG AA contrast in both themes", async ({ page }) => {
    await heynotePage.goto()
    await page.locator(".status-block.settings").click()
    const dialog = page.locator(".settings .dialog")
    const appearance = dialog.locator(".sidebar li.tab-appearance")
    await appearance.click()

    for (const theme of ["light", "dark"]) {
        await dialog.locator("select.theme").selectOption(theme)
        await expect(page.locator("html")).toHaveAttribute("theme", theme)
        await expect(appearance).toHaveClass(/\bactive\b/)

        const ratio = await appearance.evaluate((label) => {
            const { color, backgroundColor } = getComputedStyle(label)
            const luminance = (rgb) => {
                const [r, g, b] = rgb.match(/\d+/g).map((channel) => {
                    const value = Number(channel) / 255
                    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
                })
                return 0.2126 * r + 0.7152 * g + 0.0722 * b
            }
            const foreground = luminance(color)
            const background = luminance(backgroundColor)
            return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05)
        })
        expect(ratio, `${theme} selected category contrast`).toBeGreaterThanOrEqual(4.5)
    }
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
