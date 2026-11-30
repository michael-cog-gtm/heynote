import { test, expect } from "@playwright/test"
import { HeynotePage } from "./test-utils.js"

const storedBuffer = (page, path) => page.evaluate(path => localStorage.getItem(`heynote-library__${path}`), path)
const visibleEditor = page => page.locator(".cm-editor:visible .cm-content")

async function openWorkNote(page) {
    await page.locator(".buffer-tree .buffer", { hasText: "Work" }).click()
    await expect(visibleEditor(page)).toContainText("Original work")
}

async function openWithSharedNotes(page, context) {
    const first = new HeynotePage(page)
    await first.goto()
    await first.setContent("\n∞∞∞text\nOriginal Scratch")
    await page.evaluate(() => window._heynote_editor.notesStore.saveNewBuffer("work.txt", "Work", "\n∞∞∞text\nOriginal work"))
    const secondPage = await context.newPage()
    await new HeynotePage(secondPage).goto()
    return { first, secondPage }
}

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

for (const operation of ["rename", "rename without changing the path of", "move"]) {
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

        if (operation.startsWith("rename")) {
            await secondPage.evaluate(() => window._heynote_editor.notesStore.editBufferMetadata("work.txt"))
            const name = secondPage.locator(".new-note input[placeholder='Name']")
            await name.fill(operation === "rename" ? "Renamed work" : "WORK")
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

test("closing a note with a rejected draft leaves it open", async ({ page, context }) => {
    const { secondPage } = await openWithSharedNotes(page, context)
    await openWorkNote(page)
    await openWorkNote(secondPage)
    await visibleEditor(page).pressSequentially(" newer")
    await page.evaluate(() => window._heynote_editor.save())
    const latestWork = await storedBuffer(page, "work.txt")
    await visibleEditor(secondPage).pressSequentially(" unsaved")
    const conflict = secondPage.locator(".error-messages")
    await expect(conflict).toContainText("changed in another tab")
    await conflict.getByRole("button", { name: "Close" }).click()
    const tab = secondPage.locator(".tab-item", { hasText: "Work" })
    await tab.hover()
    await tab.locator("button.close").click()
    await expect(tab).toHaveClass(/active/)
    await expect(visibleEditor(secondPage)).toContainText("unsaved")
    expect(await storedBuffer(page, "work.txt")).toBe(latestWork)
})

test("confirming deletion of a stale draft shows its conflict again", async ({ page, context }) => {
    const { secondPage } = await openWithSharedNotes(page, context)
    await openWorkNote(page)
    await openWorkNote(secondPage)
    await visibleEditor(page).pressSequentially(" newer")
    await page.evaluate(() => window._heynote_editor.save())
    const latestWork = await storedBuffer(page, "work.txt")
    await visibleEditor(secondPage).pressSequentially(" unsaved")
    const conflict = secondPage.locator(".error-messages")
    await expect(conflict).toContainText("changed in another tab")
    await conflict.getByRole("button", { name: "Close" }).click()
    await expect(conflict).toHaveCount(0)

    await secondPage.evaluate(() => window._heynote_editor.notesStore.openBufferSelector())
    const item = secondPage.locator(".note-selector .item").filter({
        has: secondPage.getByText("Work", { exact: true }),
    })
    await item.hover()
    await item.locator(".show-actions").click()
    await item.getByRole("button", { name: "Delete", exact: true }).click()
    await item.getByRole("button", { name: "Really Delete?" }).click()
    await expect(conflict).toContainText("\"work.txt\" because it changed in another tab")
    await expect(visibleEditor(secondPage)).toContainText("unsaved")
    expect(await storedBuffer(page, "work.txt")).toBe(latestWork)
})

test("a block move into a stale cached note leaves both notes unchanged", async ({ page, context }) => {
    const { secondPage } = await openWithSharedNotes(page, context)
    await openWorkNote(page)
    await openWorkNote(secondPage)
    await secondPage.locator(".tab-item", { hasText: "Scratch" }).click()
    const scratchBefore = await storedBuffer(page, "scratch.txt")
    await visibleEditor(page).pressSequentially(" newer")
    await page.evaluate(() => window._heynote_editor.save())
    const workBefore = await storedBuffer(page, "work.txt")
    const second = new HeynotePage(secondPage)
    await visibleEditor(secondPage).press(second.agnosticKey("Mod+S"))
    await secondPage.keyboard.press("Enter")
    await expect(secondPage.locator(".error-messages")).toContainText("changed in another tab")
    await secondPage.evaluate(() => window._heynote_editor.save())
    expect(await storedBuffer(page, "scratch.txt")).toBe(scratchBefore)
    expect(await storedBuffer(page, "work.txt")).toBe(workBefore)
    await secondPage.locator(".error-messages button.close").click()
    await secondPage.locator(".tab-item", { hasText: "Work" }).click()
    await expect(visibleEditor(secondPage)).not.toContainText("Original Scratch")
})

test("canceling a real browser reload keeps a conflicted draft and lets another note undo its close-time save", async ({ page, context, browserName }) => {
    test.skip(browserName !== "chromium", "Native Chromium reload confirmation")
    const { first, secondPage } = await openWithSharedNotes(page, context)
    await first.setContent("\n∞∞∞text\nNewer Scratch")
    await visibleEditor(secondPage).pressSequentially(" draft")
    await expect(secondPage.locator(".error-messages")).toContainText("changed in another tab")
    await secondPage.locator(".error-messages button.close").click()
    await openWorkNote(secondPage)
    await secondPage.evaluate(() => window._heynote_editor.save())
    const originalWork = await storedBuffer(page, "work.txt")
    await visibleEditor(secondPage).pressSequentially("X")
    expect(await storedBuffer(page, "work.txt")).toBe(originalWork)

    const dialogPromise = secondPage.waitForEvent("dialog").then(async dialog => {
        const type = dialog.type()
        await dialog.dismiss()
        return type
    })
    await secondPage.evaluate(() => { setTimeout(() => window.location.reload()) })
    expect(await dialogPromise).toBe("beforeunload")
    expect(await storedBuffer(page, "work.txt")).toContain("X")
    await secondPage.evaluate(() => window._heynote_editor.undo())
    await expect.poll(() => storedBuffer(page, "work.txt")).toBe(originalWork)
    await secondPage.locator(".tab-item", { hasText: "Scratch" }).click()
    await expect(visibleEditor(secondPage)).toContainText("draft")
})

test("caret-only changes do not warn or overwrite a newer note on unload", async ({ page, context }) => {
    const { first, secondPage } = await openWithSharedNotes(page, context)
    const cursorPosition = () => secondPage.evaluate(() => window._heynote_editor.getCursorPosition())
    const initialPosition = await cursorPosition()
    await visibleEditor(secondPage).press("ArrowLeft")
    expect(await cursorPosition()).not.toBe(initialPosition)
    await first.setContent("\n∞∞∞text\nNewer Scratch")
    const latestScratch = await storedBuffer(page, "scratch.txt")
    expect(await secondPage.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(true)
    await expect(secondPage.locator(".error-messages")).toHaveCount(0)
    expect(await storedBuffer(page, "scratch.txt")).toBe(latestScratch)
})

test("an occupied destination shows a conflict and refreshes the library", async ({ page, context }) => {
    const { secondPage } = await openWithSharedNotes(page, context)
    await openWorkNote(secondPage)
    const workBefore = await storedBuffer(page, "work.txt")
    await secondPage.evaluate(() => window._heynote_editor.notesStore.editBufferMetadata("work.txt"))
    const name = secondPage.locator(".new-note input[placeholder='Name']")
    await expect(name).toHaveValue("Work")
    await page.evaluate(() => window._heynote_editor.notesStore.saveNewBuffer("planned.txt", "Someone else's note", "\n∞∞∞text\nKeep this note"))
    await name.fill("Planned")
    await name.press("Enter")
    await expect(secondPage.locator(".error-messages")).toContainText("\"planned.txt\" because a note already exists")
    await expect(secondPage.locator(".buffer-tree .buffer", { hasText: "Someone else's note" })).toBeVisible()
    expect(await storedBuffer(page, "work.txt")).toBe(workBefore)
    expect(await storedBuffer(page, "planned.txt")).toContain("Keep this note")
})

for (const [step, storageKey, hasExistingDirectory = true] of [
    ["archive folder metadata", "heynote-library-directories"],
    ["the Scratch reset", "heynote-library__scratch.txt"],
    ["the Scratch reset in a fresh library", "heynote-library__scratch.txt", false],
]) {
    test(`a failed save of ${step} rolls back the archive and allows a retry`, async ({ page }) => {
        const app = new HeynotePage(page)
        await app.goto()
        await app.setContent("\n∞∞∞text\nKeep Scratch")
        if (hasExistingDirectory) {
            await page.evaluate(() => window.heynote.buffer.createDirectory("existing"))
        }
        const directoriesBefore = await page.evaluate(() => localStorage.getItem("heynote-library-directories"))
        expect(directoriesBefore).toBe(hasExistingDirectory ? "[\"existing\"]" : null)
        const scratchBefore = await storedBuffer(page, "scratch.txt")
        const error = await page.evaluate(async failedKey => {
            const setItem = Storage.prototype.setItem
            Storage.prototype.setItem = function (key, value) {
                if (key === failedKey) {
                    throw new DOMException("Storage is over quota", "QuotaExceededError")
                }
                return setItem.call(this, key, value)
            }
            try {
                await window._heynote_editor.notesStore.archiveScratchBuffer("archive/saved.txt", "Saved")
            } catch (failure) {
                return failure.name
            } finally {
                Storage.prototype.setItem = setItem
            }
        }, storageKey)
        expect(error).toBe("QuotaExceededError")
        expect(await storedBuffer(page, "archive/saved.txt")).toBeNull()
        expect(await page.evaluate(() => window.heynote.buffer.getDirectoryList())).toEqual(hasExistingDirectory ? ["existing"] : [])
        expect(await page.evaluate(() => localStorage.getItem("heynote-library-directories"))).toBe(directoriesBefore)
        expect(await storedBuffer(page, "scratch.txt")).toBe(scratchBefore)
        await expect(visibleEditor(page)).toContainText("Keep Scratch")

        await page.evaluate(() => window._heynote_editor.notesStore.archiveScratchBuffer("archive/saved.txt", "Saved"))
        expect(await storedBuffer(page, "archive/saved.txt")).toContain("Keep Scratch")
        expect(await storedBuffer(page, "scratch.txt")).toContain("Welcome to Heynote!")
    })
}
