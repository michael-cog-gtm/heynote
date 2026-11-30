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

for (const hasDraft of [false, true]) {
    test(`a stale tab ${hasDraft ? "with" : "without"} a draft cannot archive Scratch`, async ({ page, context }) => {
        const firstTab = new HeynotePage(page)
        await firstTab.goto()
        await firstTab.setContent("\n∞∞∞text\nOriginal Scratch")

        const secondPage = await context.newPage()
        await new HeynotePage(secondPage).goto()
        await expect(secondPage.locator(".cm-content")).toContainText("Original Scratch")
        await firstTab.setContent("\n∞∞∞text\nNewer Scratch")
        const latestScratch = await page.evaluate(() => localStorage.getItem("heynote-library__scratch.txt"))

        await secondPage.evaluate(async (hasDraft) => {
            const editor = window._heynote_editor
            if (hasDraft) {
                await editor.setContent("\n∞∞∞text\nUnsaved Scratch draft")
            }
            editor.notesStore.openArchiveScratchDialog()
        }, hasDraft)

        const name = secondPage.locator(".new-buffer input[placeholder='Name']")
        await name.fill("Stale archive")
        await name.press("Enter")
        await expect(secondPage.locator(".error-messages")).toContainText("changed in another tab")
        await expect(secondPage.locator(".new-buffer")).toBeVisible()
        await expect(secondPage.locator(".cm-content")).toContainText(hasDraft ? "Unsaved Scratch draft" : "Original Scratch")
        expect(await page.evaluate(() => ({
            archived: localStorage.getItem("heynote-library__archive/stale-archive.txt"),
            directories: localStorage.getItem("heynote-library-directories"),
            scratch: localStorage.getItem("heynote-library__scratch.txt"),
        }))).toEqual({ archived: null, directories: null, scratch: latestScratch })
    })
}

for (const operation of ["rename", "move"]) {
    test(`a stale tab cannot ${operation} a changed note`, async ({ page, context }) => {
        const firstTab = new HeynotePage(page)
        await firstTab.goto()
        await page.evaluate(async () => {
            const store = window._heynote_editor.notesStore
            await window.heynote.buffer.createDirectory("folder")
            await store.saveNewBuffer("work.txt", "Work", "\n∞∞∞text\nOriginal work")
            store.openBuffer("work.txt")
        })
        await expect(page.locator(".cm-editor:visible .cm-content")).toContainText("Original work")

        const secondPage = await context.newPage()
        await new HeynotePage(secondPage).goto()
        await secondPage.locator(".buffer-tree .buffer", { hasText: "Work" }).click()
        const visibleContent = secondPage.locator(".cm-editor:visible .cm-content")
        await expect(visibleContent).toContainText("Original work")
        await page.locator(".cm-editor:visible .cm-content").pressSequentially("updated")
        await page.evaluate(() => window._heynote_editor.save())
        const latestWork = await page.evaluate(() => localStorage.getItem("heynote-library__work.txt"))
        expect(latestWork).toContain("updated")

        if (operation === "rename") {
            await secondPage.evaluate(() => window._heynote_editor.notesStore.editBufferMetadata("work.txt"))
            const name = secondPage.locator(".new-note input[placeholder='Name']")
            await name.fill("Renamed work")
            await name.press("Enter")
            await expect(secondPage.locator(".new-note")).toBeVisible()
        } else {
            const source = secondPage.locator(".buffer-tree .buffer", { hasText: "Work" })
            const target = secondPage.locator(".buffer-tree .folder", { hasText: "folder" })
            await source.dragTo(target)
        }

        await expect(secondPage.locator(".error-messages")).toContainText("changed in another tab")
        await expect(secondPage.locator(".status .note")).toContainText("Work")
        await expect(visibleContent).toContainText("Original work")
        expect(await page.evaluate(() => ({
            source: localStorage.getItem("heynote-library__work.txt"),
            renamed: localStorage.getItem("heynote-library__renamed-work.txt"),
            moved: localStorage.getItem("heynote-library__folder/work.txt"),
        }))).toEqual({ source: latestWork, renamed: null, moved: null })
    })
}
