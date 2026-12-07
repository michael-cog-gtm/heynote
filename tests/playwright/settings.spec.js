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

test("Settings fields expose their accessible names", async ({ page }) => {
    await heynotePage.goto()
    await page.locator(".status-block.settings").click()
    const sidebar = page.locator(".settings .sidebar")

    await sidebar.getByText("Editing", { exact: true }).click()
    for (const name of ["Tab Size", "Indent Using", "Default Block Language"]) {
        await expect(page.getByRole("combobox", { name, exact: true })).toBeVisible()
    }

    await sidebar.getByText("Appearance", { exact: true }).click()
    for (const name of ["Color Theme", "Font Family", "Font Size", "Cursor Blink Rate"]) {
        await expect(page.getByRole("combobox", { name, exact: true })).toBeVisible()
    }

    await sidebar.getByText("Key Bindings", { exact: true }).click()
    await expect(page.getByRole("combobox", { name: "Keymap", exact: true })).toBeVisible()
    await page.getByRole("button", { name: "Add Keybinding", exact: true }).click()
    await expect(page.getByRole("textbox", { name: "Key", exact: true })).toBeVisible()
    await expect(page.getByRole("combobox", { name: "Command", exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Show commands", exact: true })).toBeVisible()
})

test("the macOS Emacs Meta Key field exposes its accessible name", async ({ page }) => {
    await page.addInitScript(() => {
        Object.defineProperty(navigator, "platform", { value: "MacIntel" })
    })
    await heynotePage.goto()
    await page.locator(".status-block.settings").click()
    await page.locator(".settings .sidebar").getByText("Key Bindings", { exact: true }).click()
    await page.getByRole("combobox", { name: "Keymap", exact: true }).selectOption("emacs")
    await expect(page.getByRole("combobox", { name: "Meta Key", exact: true })).toBeVisible()
})
