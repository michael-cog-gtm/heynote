import { test, expect, _electron as electron } from '@playwright/test'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs/promises'
import { execFileSync, spawn } from 'node:child_process'
import { FileLibrary } from '../../electron/main/file-library'

import { HeynotePage } from "./test-utils.js"
import { parseImagesFromString } from "../../src/editor/image/image-parsing.js"
import { AUTO_SAVE_INTERVAL } from "../../src/common/constants.js"
import { NoteFormat } from "../../src/common/note-format.js"

const macOnlyTest = process.platform === "darwin" ? test : test.skip
const windowsAndLinuxTest = ["win32", "linux"].includes(process.platform) ? test : test.skip
const unixOnlyTest = ["darwin", "linux"].includes(process.platform) ? test : test.skip


async function ensureElectronBuild() {
    const mainPath = path.join(process.cwd(), 'dist-electron', 'main', 'index.js')
    const preloadPath = path.join(process.cwd(), 'dist-electron', 'preload', 'index.js')
    try {
        await fs.stat(mainPath)
        await fs.stat(preloadPath)
        return
    } catch {
        // build below
    }

    await new Promise((resolve, reject) => {
        const child = spawn('npx', ['vite', 'build'], {
            stdio: 'inherit',
            env: {
                ...process.env,
            },
        })
        child.on('error', reject)
        child.on('exit', (code) => {
            if (code === 0) {
                resolve()
                return
            }
            reject(new Error(`vite build failed with exit code ${code}`))
        })
    })
}

async function dirExists(path) {
    try {
        const stat = await fs.stat(path);
        return stat.isDirectory();
    } catch (err) {
        if (err.code === "ENOENT") return false;
        throw err; // other errors (permissions etc.)
    }
}

async function removeDirWithRetry(dirPath, retries = 10) {
    // On Windows, Electron/Chromium can keep files (e.g. the DIPS database) locked
    // for a short while after the process exits, which surfaces as EBUSY/EPERM.
    const retryable = new Set(["ENOTEMPTY", "EBUSY", "EPERM"])
    for (let attempt = 0; attempt <= retries; attempt += 1) {
        try {
            await fs.rm(dirPath, { recursive: true, force: true })
            return
        } catch (err) {
            if (!retryable.has(err.code) || attempt === retries) {
                throw err
            }
            await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)))
        }
    }
}


test.describe('electron app', { tag: "@e2e" }, () => {
    test.describe.configure({ mode: 'serial' });
    test.skip(({ browserName }) => browserName !== 'chromium', 'Electron runs only once under chromium')

    /**@type{HeynotePage}*/
    let heynotePage
    let electronApp
    let tmpRoot
    let userDataDir
    let page

    test.beforeEach(async ({ }) => {
        test.setTimeout(60000)
        await ensureElectronBuild()
        tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'heynote-e2e-'))
        userDataDir = path.join(tmpRoot, 'user-data')
        await fs.mkdir(userDataDir)

        electronApp = await electron.launch({
            args: ['--no-sandbox', 'tests/playwright/electron-runner.cjs'],
            env: {
                ...process.env,
                HEYNOTE_TEST_USER_DATA_DIR: userDataDir,
            },
        })

        page = await electronApp.firstWindow()
        await page.waitForLoadState('domcontentloaded')


        heynotePage = new HeynotePage(page)
        //await heynotePage.goto()
    })
    test.afterEach(async ({ page }) => {
        if (electronApp) {
            await electronApp.close()
        }
        if (await dirExists(tmpRoot)) {
            await removeDirWithRetry(tmpRoot)
        }
    })

    test('uses temp user data and notes library', async () => {
        await expect(page).toHaveTitle(/Heynote/i)

        const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'))
        const notesDir = path.join(userData, 'notes')
        const scratchPath = path.join(notesDir, 'scratch.txt')
        const configPath = path.join(userData, 'config.json')

        await expect.poll(async () => {
            return await fs.stat(scratchPath).then(() => true).catch(() => false)
        }).toBe(true)

        await expect.poll(async () => {
            return await fs.stat(configPath).then(() => true).catch(() => false)
        }).toBe(true)

        const config = JSON.parse(await fs.readFile(configPath, 'utf8'))
        expect(config.clientId).toBe('testing')

        expect(userData).toBe(userDataDir)
        expect(configPath.startsWith(userDataDir)).toBe(true)
        expect(notesDir.startsWith(userDataDir)).toBe(true)
    })

    test('buffer is saved to disk', async () => {
        //heynotePage.goto()
        //await page.waitForTimeout(3000)
        await expect.poll(async () => (await heynotePage.getBlocks()).length).toBeGreaterThan(0)
        //console.log("blocks:", await heynotePage.getBlocks())
        await page.locator(".cm-content").first().click()
        await page.locator("body").press(heynotePage.agnosticKey("Mod+A"))
        await page.locator("body").press(heynotePage.agnosticKey("Mod+A"))
        await page.locator("body").pressSequentially("Hello World!")
        await expect.poll(async () => await heynotePage.getBlockContent(0)).toBe("Hello World!")
        await heynotePage.waitForContentSaved()

        const library = new FileLibrary(path.join(userDataDir, 'notes'))
        const bufferContent = await library.load("scratch.txt")
        expect(bufferContent.endsWith("Hello World!")).toBeTruthy()
    })

    test('pastes image data, stores it, and copy button writes image to clipboard', async () => {
        await expect.poll(async () => (await heynotePage.getBlocks()).length).toBeGreaterThan(0)

        await page.evaluate(async () => {
            const canvas = document.createElement("canvas")
            canvas.width = 300
            canvas.height = 300
            const ctx = canvas.getContext("2d")
            ctx.fillStyle = "#1e90ff"
            ctx.fillRect(0, 0, canvas.width, canvas.height)
            const blob = await new Promise((resolve) =>
                canvas.toBlob(resolve, "image/png")
            )
            const item = new ClipboardItem({ [blob.type]: blob })

            window.__testClipboardItems = [item]
            window.__clipboardWriteItems = []

            navigator.clipboard.read = async () => window.__testClipboardItems
            navigator.clipboard.write = async (items) => {
                window.__clipboardWriteItems = items
            }
        })

        await page.locator("body").press(heynotePage.agnosticKey("Mod+V"))

        await expect.poll(async () => {
            const content = await heynotePage.getContent()
            return parseImagesFromString(content)
        }).not.toHaveLength(0)

        await expect(page.locator(".heynote-image")).toHaveCount(1)

        const content = await heynotePage.getContent()
        const images = parseImagesFromString(content)
        expect(images).toHaveLength(1)
        expect(images[0].file.startsWith("heynote-file://image/")).toBe(true)

        const encodedName = images[0].file.replace("heynote-file://image/", "")
        const filename = decodeURIComponent(encodedName)
        const storedPath = path.join(userDataDir, "notes", ".images", filename)

        await expect.poll(async () => {
            return await fs.stat(storedPath).then((stat) => stat.size > 0).catch(() => false)
        }).toBe(true)
        //await page.waitForTimeout(100000)
        await page.evaluate(() => {
            const button = document.querySelector(".heynote-image .buttons-container button")
            if (!button) {
                throw new Error("Copy button not found")
            }
            button.click()
        })

        await expect.poll(async () => {
            const types = await page.evaluate(() => {
                return (window.__clipboardWriteItems || []).flatMap((item) => item.types)
            })
            return types.some((type) => type.startsWith("image/"))
        }).toBe(true)
    })

    async function setUnsavedScratchContent(suffix) {
        await expect.poll(() => page.evaluate(() => (
            window._heynote_editor?.path === "scratch.txt" && window._heynote_editor.contentLoaded
        ))).toBe(true)
        await page.evaluate((suffix) => {
            const editor = window._heynote_editor
            return editor.setContent(editor.getContent() + suffix)
        }, suffix)
        const scratchPath = path.join(userDataDir, "notes", "scratch.txt")
        expect(await fs.readFile(scratchPath, "utf8")).not.toContain(suffix)
        return scratchPath
    }

    async function cacheNote(notePath, content) {
        await expect.poll(() => page.evaluate(() => Boolean(window._heynote_editor))).toBe(true)
        const fullPath = path.join(userDataDir, "notes", notePath)
        await fs.mkdir(path.dirname(fullPath), { recursive: true })
        await fs.writeFile(fullPath, content)
        await page.evaluate((notePath) => window._heynote_editor.notesStore.openBuffer(notePath), notePath)
        await expect.poll(() => page.evaluate(() => window._heynote_editor.path)).toBe(notePath)
        await page.evaluate(() => window._heynote_editor.contentLoadedPromise.catch(() => {}))
        return fullPath
    }

    macOnlyTest("saves and hides on close, reopens on activation, and still quits explicitly", async () => {
        const configPath = path.join(userDataDir, "config.json")
        const { settings } = JSON.parse(await fs.readFile(configPath, "utf8"))
        await heynotePage.setSettings({ ...settings, showInMenu: true })
        const syncedPath = await cacheNote("folder/synced.txt", "\n∞∞∞text\nOriginal text")
        await page.evaluate(() => window._heynote_editor.notesStore.openBuffer("scratch.txt"))
        const scratchPath = await setUnsavedScratchContent("Saved by window close")
        const syncedContent = "\n∞∞∞text\nEdited elsewhere"
        await fs.writeFile(syncedPath, syncedContent)

        await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
        await expect.poll(() => electronApp.evaluate(({ BrowserWindow, app }) => ({
            windowVisible: BrowserWindow.getAllWindows()[0]?.isVisible(),
            dockVisible: app.dock.isVisible(),
        }))).toEqual({ windowVisible: false, dockVisible: true })
        expect(await fs.readFile(scratchPath, "utf8")).toContain("Saved by window close")
        expect(await fs.readFile(syncedPath, "utf8")).toBe(syncedContent)
        const externalEdit = " External edit while hidden"
        await fs.appendFile(scratchPath, externalEdit)
        await electronApp.evaluate(async ({ BrowserWindow }) => {
            const window = BrowserWindow.getAllWindows()[0]
            for (const listener of window.listeners("focus")) {
                await listener.call(window)
            }
        })
        expect(await heynotePage.getContent()).not.toContain(externalEdit)

        await electronApp.evaluate(({ app }) => app.emit("activate", {}, true))
        await expect.poll(() => electronApp.evaluate(({ BrowserWindow }) => (
            BrowserWindow.getAllWindows()[0]?.isVisible()
        ))).toBe(true)
        expect(await heynotePage.getContent()).toContain("Saved by window close")
        await expect.poll(() => heynotePage.getContent()).toContain(externalEdit)

        await setUnsavedScratchContent("Saved by explicit quit")
        await electronApp.close()
        electronApp = null
        expect(await fs.readFile(scratchPath, "utf8")).toContain("Saved by explicit quit")
    })

    windowsAndLinuxTest("saves and quits on window close without a tray icon", async () => {
        const scratchPath = await setUnsavedScratchContent("Saved by window close")
        await Promise.all([
            electronApp.waitForEvent("close"),
            electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close()),
        ])
        electronApp = null
        expect(await fs.readFile(scratchPath, "utf8")).toContain("Saved by window close")
    })

    unixOnlyTest("warns and keeps dirty edits when a cached note is no longer a regular file", async () => {
        const original = "\n∞∞∞text\nOriginal text"
        const notePath = await cacheNote("folder/replaced.txt", original)
        await page.evaluate(() => {
            const editor = window._heynote_editor
            return editor.setContent(editor.getContent() + " unsaved edit")
        })
        await electronApp.evaluate(({ dialog }) => {
            dialog.showMessageBox = async (window, options) => {
                process.closeWarning = options
                return { response: 0 }
            }
        })
        const fifoPath = path.join(tmpRoot, "fifo")
        execFileSync("mkfifo", [fifoPath])
        await fs.rename(fifoPath, notePath)
        try {
            await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
            await expect.poll(() => electronApp.evaluate(() => process.closeWarning)).toMatchObject({
                detail: expect.stringContaining("folder/replaced.txt"),
                buttons: ["Keep Heynote Open", process.platform === "darwin" ? "Close Anyway" : "Quit Without Saving"],
            })
            await expect.poll(() => page.evaluate(() => window._heynote_editor.saveOnUnload)).toBe(true)
            expect(await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true)
            expect(await heynotePage.getContent()).toContain("Original text unsaved edit")
            expect((await fs.stat(notePath)).isFIFO()).toBe(true)
        } finally {
            await fs.unlink(notePath)
            await fs.writeFile(notePath, original)
        }
    })

    for (const trigger of ["Quit", "window close"]) {
        test(`${trigger} works before the editor has a close listener`, async () => {
            await expect.poll(() => page.evaluate(() => (
                window.heynote?.buffer.exists("scratch.txt").catch(() => false)
            ))).toBe(true)
            const editorUrl = page.url()
            await page.goto("about:blank")
            expect(await page.evaluate(() => window._heynote_editor)).toBeUndefined()

            const requestClose = () => electronApp.evaluate(({ app, BrowserWindow }, trigger) => {
                if (trigger === "Quit") {
                    app.quit()
                } else {
                    BrowserWindow.getAllWindows()[0].close()
                }
            }, trigger)
            if (trigger === "Quit" || process.platform !== "darwin") {
                try {
                    await Promise.all([electronApp.waitForEvent("close", { timeout: 5000 }), requestClose()])
                } catch (error) {
                    await electronApp.evaluate(({ app }) => app.exit()).catch(() => {})
                    throw error
                } finally {
                    electronApp = null
                }
                return
            }

            const windowVisible = () => electronApp.evaluate(({ BrowserWindow }) => (
                BrowserWindow.getAllWindows()[0]?.isVisible()
            ))
            await requestClose()
            await expect.poll(windowVisible).toBe(false)
            await electronApp.evaluate(({ app }) => app.emit("activate", {}, true))
            await expect.poll(windowVisible).toBe(true)
            await page.goto(editorUrl)
            const scratchPath = await setUnsavedScratchContent("Saved after early close")
            await requestClose()
            await expect.poll(windowVisible).toBe(false)
            expect(await fs.readFile(scratchPath, "utf8")).toContain("Saved after early close")

            await electronApp.close()
            electronApp = null
        })
    }

    macOnlyTest("persists cursor and folds on close without flushing a conflicting autosave", async () => {
        const content = "\n∞∞∞text\nFirst line\nSecond line\nThird line"
        const unfoldedNote = new NoteFormat()
        unfoldedNote.content = content
        unfoldedNote.cursors = { ranges: [{ anchor: 15, head: 15 }], main: 0 }
        const unfoldedContent = unfoldedNote.serialize()
        const foldedPath = await cacheNote("folded.txt", unfoldedContent)
        await heynotePage.executeCommand("toggleBlockFold")
        await expect(page.locator(".cm-foldPlaceholder")).toBeVisible()
        expect(await heynotePage.getCursorPosition()).toBe(15)
        const cursorPath = await cacheNote("cursor.txt", content)
        await heynotePage.setCursorPosition(15)
        expect(await fs.readFile(foldedPath, "utf8")).toBe(unfoldedContent)
        expect(await fs.readFile(cursorPath, "utf8")).toBe(content)

        const syncedPath = await cacheNote("folder/synced.txt", content)
        const now = Date.now()
        await page.clock.install({ time: now })
        await page.clock.pauseAt(now + 60_000)
        await page.evaluate(() => {
            const editor = window._heynote_editor
            const save = editor.save.bind(editor)
            window.__closeAutosaves = 0
            editor.save = () => {
                window.__closeAutosaves++
                return save()
            }
            editor.view.dispatch({ changes: { from: editor.view.state.doc.length, insert: " local edit" } })
        })
        const syncedContent = "\n∞∞∞text\nEdited elsewhere"
        await fs.writeFile(syncedPath, syncedContent)

        await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
        await expect.poll(() => electronApp.evaluate(({ BrowserWindow }) => (
            BrowserWindow.getAllWindows()[0]?.isVisible()
        ))).toBe(false)
        await page.clock.runFor(AUTO_SAVE_INTERVAL + 1)
        expect(await page.evaluate(() => window.__closeAutosaves)).toBe(0)
        await page.evaluate(() => window.heynote.buffer.exists("folder/synced.txt"))

        const folded = NoteFormat.load(await fs.readFile(foldedPath, "utf8"))
        expect(folded.content).toBe(content)
        expect(folded.foldedRanges).toHaveLength(1)
        const cursor = NoteFormat.load(await fs.readFile(cursorPath, "utf8"))
        expect(cursor.content).toBe(content)
        expect(cursor.cursors.ranges).toEqual([{ anchor: 15, head: 15 }])
        expect(await fs.readFile(syncedPath, "utf8")).toBe(syncedContent)
    })

    macOnlyTest("pauses stale editor eviction while hidden and resumes it after showing", async () => {
        const notePath = "folder/synced.txt"
        const syncedPath = await cacheNote(notePath, "\n∞∞∞text\nOriginal text")
        await heynotePage.setCursorPosition(12)
        await page.evaluate(() => { window.__editorToEvict = window._heynote_editor })
        for (let i = 0; i < 5; i++) {
            await cacheNote(`other-${i}.txt`, "\n∞∞∞text\nOther note")
        }
        await page.evaluate((notePath) => {
            const cache = window._heynote_editor.notesStore._p._s.get("editorCache")
            cache.accessTimes[notePath] = 0
        }, notePath)

        const windowVisible = () => page.evaluate(() => (
            window._heynote_editor.notesStore._p._s.get("editorCache").windowVisible
        ))
        await expect.poll(windowVisible).toBe(true)
        await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
        const tryEviction = () => page.evaluate((notePath) => {
            const cache = window._heynote_editor.notesStore._p._s.get("editorCache")
            cache.freeStaleEditors()
            return Boolean(cache.cache[notePath])
        }, notePath)
        try {
            await expect.poll(windowVisible).toBe(false)
            await page.evaluate(() => window.__editorToEvict.view.dispatch({ selection: { anchor: 15 } }))
            const syncedContent = "\n∞∞∞text\nExternal edit"
            await fs.writeFile(syncedPath, syncedContent)
            expect(await tryEviction()).toBe(true)
            expect(await fs.readFile(syncedPath, "utf8")).toBe(syncedContent)
        } finally {
            await electronApp.evaluate(({ app }) => app.emit("activate", {}, true))
        }
        await expect.poll(() => page.evaluate(() => window.__editorToEvict.getContent())).toContain("External edit")
        await expect.poll(windowVisible).toBe(true)
        expect(await tryEviction()).toBe(false)
    })

    test("quit preserves external edits and deletions to cached notes", async () => {
        const syncedPath = await cacheNote("folder/synced.txt", "\n∞∞∞text\nOriginal text")
        const deletedPath = await cacheNote("folder/deleted.txt", "\n∞∞∞text\nOriginal text")
        await page.evaluate(() => window._heynote_editor.notesStore.openBuffer("scratch.txt"))
        const scratchPath = await setUnsavedScratchContent("Saved by explicit quit")
        const syncedContent = "\n∞∞∞text\nEdited elsewhere"
        await fs.writeFile(syncedPath, syncedContent)
        await fs.unlink(deletedPath)

        await electronApp.close()
        electronApp = null

        expect(await fs.readFile(syncedPath, "utf8")).toBe(syncedContent)
        await expect(fs.stat(deletedPath)).rejects.toMatchObject({ code: "ENOENT" })
        expect(await fs.readFile(scratchPath, "utf8")).toContain("Saved by explicit quit")
    })

    test("quit saves loaded notes even if another cached note failed to load", async () => {
        const invalidContent = "not valid metadata\n∞∞∞text\nInvalid note"
        const invalidPath = await cacheNote("invalid.txt", invalidContent)
        expect(await page.evaluate(() => window._heynote_editor.contentLoaded)).toBe(false)
        await page.evaluate(() => window._heynote_editor.notesStore.openBuffer("scratch.txt"))
        const scratchPath = await setUnsavedScratchContent("Saved with an unreadable note")

        await electronApp.close()
        electronApp = null

        expect(await fs.readFile(scratchPath, "utf8")).toContain("Saved with an unreadable note")
        expect(await fs.readFile(invalidPath, "utf8")).toBe(invalidContent)
    })

    for (const trigger of ["Quit", "window close"]) {
        test(`a write error during ${trigger} lets the user keep editing or proceed`, async () => {
            const hideOnClose = trigger === "window close" && process.platform === "darwin"
            const originalContent = "\n∞∞∞text\nOriginal text"
            const startClose = () => electronApp.evaluate(({ app, BrowserWindow }, trigger) => {
                if (trigger === "Quit") {
                    app.quit()
                } else {
                    BrowserWindow.getAllWindows()[0].close()
                }
            }, trigger)
            await electronApp.evaluate(({ dialog }) => {
                process.closeWarnings = []
                dialog.showMessageBox = async (window, options) => {
                    process.closeWarnings.push(options)
                    return { response: process.keepOpenOnSaveFailure ? 0 : 1 }
                }
            })
            const closeWarnings = () => electronApp.evaluate(() => process.closeWarnings)
            const windowVisible = () => electronApp.evaluate(({ BrowserWindow }) => (
                BrowserWindow.getAllWindows()[0]?.isVisible()
            ))
            const watchedPath = await cacheNote("watched.txt", originalContent)
            await page.evaluate(() => window._heynote_editor.notesStore.openBuffer("scratch.txt"))
            const scratchPath = await setUnsavedScratchContent("Saved despite a filesystem error")
            const blockedNote = "folder/blocked.txt"
            const blockedPath = await cacheNote(blockedNote, originalContent)
            const blockSave = (blocked) => electronApp.evaluate((_, { blockedNote, blocked }) => {
                const fs = process.getBuiltinModule("node:fs")
                const { basename, dirname } = process.getBuiltinModule("node:path")
                if (!process.originalRenameSync) {
                    process.originalRenameSync = fs.renameSync
                }
                fs.renameSync = blocked ? (source, target) => {
                    if (`${basename(dirname(target))}/${basename(target)}` === blockedNote) {
                        throw new Error("Test denied the note rename")
                    }
                    return process.originalRenameSync(source, target)
                } : process.originalRenameSync
            }, { blockedNote, blocked })
            await blockSave(true)
            await expect(page.evaluate(({ blockedNote, originalContent }) => (
                window.heynote.buffer.save(blockedNote, originalContent)
            ), { blockedNote, originalContent })).rejects.toThrow("Test denied the note rename")
            const now = Date.now()
            await page.clock.install({ time: now })
            await page.clock.pauseAt(now + 60_000)
            await page.evaluate(() => {
                const editor = window._heynote_editor
                const save = editor.save.bind(editor)
                editor.save = async () => {
                    try {
                        await save()
                    } catch (error) {
                        window.__autosaveError = error.message
                    }
                }
                editor.focus()
            })
            await page.keyboard.insertText(" retryable edit")
            await page.clock.runFor(32)
            await expect.poll(() => heynotePage.getContent()).toContain("Original text retryable edit")
            await page.clock.runFor(AUTO_SAVE_INTERVAL + 1)
            await expect.poll(() => page.evaluate(() => window.__autosaveError)).toContain("Test denied the note rename")
            expect(await fs.readFile(blockedPath, "utf8")).toBe(originalContent)

            await electronApp.evaluate(() => { process.keepOpenOnSaveFailure = true })
            await startClose()
            await expect.poll(closeWarnings).toEqual([expect.objectContaining({
                detail: expect.stringContaining("folder/blocked.txt"),
                buttons: ["Keep Heynote Open", hideOnClose ? "Close Anyway" : "Quit Without Saving"],
                defaultId: 0,
                cancelId: 0,
            })])
            await expect.poll(windowVisible).toBe(true)
            await expect.poll(() => page.evaluate(() => window._heynote_editor.saveOnUnload)).toBe(true)
            await electronApp.evaluate(() => { process.keepOpenOnSaveFailure = false })
            expect(await fs.readFile(scratchPath, "utf8")).toContain("Saved despite a filesystem error")
            expect(await fs.readFile(blockedPath, "utf8")).toBe(originalContent)
            await page.evaluate(() => window._heynote_editor.notesStore.openBuffer("watched.txt"))
            await expect.poll(() => heynotePage.getContent()).toContain("Original text")
            await fs.appendFile(watchedPath, " Watcher is still running")
            await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].emit("focus"))
            await expect.poll(() => heynotePage.getContent()).toContain("Watcher is still running")
            await page.evaluate(() => window._heynote_editor.notesStore.openBuffer("folder/blocked.txt"))
            await expect.poll(() => heynotePage.getContent()).toContain("retryable edit")
            await blockSave(false)
            await page.evaluate(() => {
                const editor = window._heynote_editor
                editor.view.dispatch({ changes: { from: editor.view.state.doc.length, insert: " autosave restored" } })
            })
            await page.clock.runFor(AUTO_SAVE_INTERVAL + 1)
            await expect.poll(() => fs.readFile(blockedPath, "utf8")).toContain("retryable edit autosave restored")

            const savedContent = await fs.readFile(blockedPath, "utf8")
            await page.evaluate(() => {
                const editor = window._heynote_editor
                editor.view.dispatch({ changes: { from: editor.view.state.doc.length, insert: " save blocked again" } })
            })
            await blockSave(true)
            if (hideOnClose) {
                await startClose()
                await expect.poll(windowVisible).toBe(false)
                expect(await closeWarnings()).toHaveLength(2)
                await electronApp.evaluate(({ app }) => app.emit("activate", {}, true))
                await expect.poll(windowVisible).toBe(true)
                await expect.poll(() => heynotePage.getContent()).toContain("save blocked again")
                await blockSave(false)
            } else {
                await Promise.all([electronApp.waitForEvent("close"), startClose()])
                electronApp = null
            }
            expect(await fs.readFile(blockedPath, "utf8")).toBe(savedContent)
        })
    }
})
