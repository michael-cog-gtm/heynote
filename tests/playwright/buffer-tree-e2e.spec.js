import { test, expect, _electron as electron } from "@playwright/test"
import os from "node:os"
import path from "node:path"
import fs from "node:fs/promises"
import { spawn } from "node:child_process"

async function ensureElectronBuild() {
    const mainPath = path.join(process.cwd(), "dist-electron", "main", "index.js")
    const preloadPath = path.join(process.cwd(), "dist-electron", "preload", "index.js")

    try {
        await fs.stat(mainPath)
        await fs.stat(preloadPath)
        return
    } catch {
        // Build below when dist artifacts are missing.
    }

    await new Promise((resolve, reject) => {
        const child = spawn("npx", ["vite", "build"], {
            stdio: "inherit",
            env: {
                ...process.env,
            },
        })
        child.on("error", reject)
        child.on("exit", (code) => {
            if (code === 0) {
                resolve()
                return
            }
            reject(new Error(`vite build failed with exit code ${code}`))
        })
    })
}

async function dirExists(pathToCheck) {
    try {
        const stat = await fs.stat(pathToCheck)
        return stat.isDirectory()
    } catch (err) {
        if (err.code === "ENOENT") {
            return false
        }
        throw err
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

test.describe("buffer tree folder e2e", { tag: "@e2e" }, () => {
    let electronApp
    let page
    let tmpRoot
    let userDataDir

    test.beforeEach(async () => {
        test.setTimeout(60000)
        await ensureElectronBuild()
        tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "heynote-buffer-tree-e2e-"))
        userDataDir = path.join(tmpRoot, "user-data")
        await fs.mkdir(userDataDir)

        electronApp = await electron.launch({
            args: ["--no-sandbox", "tests/playwright/electron-runner.cjs"],
            env: {
                ...process.env,
                HEYNOTE_TEST_USER_DATA_DIR: userDataDir,
            },
        })

        page = await electronApp.firstWindow()
        await page.waitForLoadState("domcontentloaded")
        await expect(page.locator(".cm-editor")).toBeVisible()
    })

    test.afterEach(async () => {
        if (electronApp) {
            await electronApp.close()
        }
        if (await dirExists(tmpRoot)) {
            await removeDirWithRetry(tmpRoot)
        }
    })

    async function ensureLeftPanelVisible() {
        if ((await page.locator(".left-panel").count()) === 0) {
            await page.locator(".status .status-block.sidebar").click()
        }
        await expect(page.locator(".left-panel")).toBeVisible()
        await expect(page.locator(".buffer-tree")).toBeVisible()
    }

    test("creates folder from inline buffer-tree input", async () => {
        await ensureLeftPanelVisible()

        await electronApp.evaluate(({ BrowserWindow }) => {
            BrowserWindow.getAllWindows()[0].webContents.send("bufferTree:createFolder", "")
        })

        const input = page.locator(".buffer-tree input[placeholder='New folder name']")
        await expect(input).toBeVisible()
        await input.fill("alpha")
        await input.press("Enter")

        await expect.poll(async () => {
            const alphaPath = path.join(userDataDir, "notes", "alpha")
            return await fs.stat(alphaPath).then((stat) => stat.isDirectory()).catch(() => false)
        }).toBe(true)

        await expect(page.locator(".buffer-tree .folder", { hasText: "alpha" })).toBeVisible()
    })

    async function openFolderNote(folders = ["work"]) {
        const folder = path.join(userDataDir, "notes", ...folders)
        const notePath = path.join(folder, "note.txt")
        const noteHeader = JSON.stringify({ formatVersion: "2.0.0", name: "Folder note" })
            + "\n∞∞∞text-a;created=2026-01-01T00:00:00.000Z\n"
        await fs.mkdir(folder, { recursive: true })
        await fs.writeFile(notePath, noteHeader + "Original content")

        await ensureLeftPanelVisible()
        await page.waitForFunction(() => Boolean(window._heynote_buffer_tree))
        await page.evaluate(() => window._heynote_buffer_tree.updateBuffers())
        for (const name of folders) {
            await page.getByRole("treeitem", { name, exact: true }).click()
        }
        await page.getByRole("treeitem", { name: "Folder note", exact: true }).click()
        const editor = page.locator(".cm-content:visible")
        await expect(editor).toContainText("Original content")
        return { folder, notePath, noteHeader, editor }
    }

    test("reloads an open note in a folder after an external edit", async () => {
        const { notePath, noteHeader, editor } = await openFolderNote()

        await editor.press("End")
        await editor.press("!")
        await expect.poll(() => fs.readFile(notePath, "utf8")).toContain("Original content!")

        await fs.writeFile(notePath, noteHeader + "Edited outside Heynote")
        await expect(editor).toContainText("Edited outside Heynote")
    })

    for (const operation of ["rename", "delete"]) {
        test(`reloads an open note after ${operation} and recreation of its folder`, async () => {
            test.skip(process.platform !== "linux", "Exercises Linux directory watcher recovery")
            const { folder, notePath, noteHeader, editor } = await openFolderNote()

            if (operation === "rename") {
                await fs.rename(folder, path.join(tmpRoot, "previous-work"))
            } else {
                await fs.rm(folder, { recursive: true })
            }
            await fs.mkdir(folder)
            await fs.writeFile(notePath, noteHeader + "Restored content")
            await expect(editor).toContainText("Restored content")

            await fs.writeFile(notePath, noteHeader + "Edited after restoration")
            await expect(editor).toContainText("Edited after restoration")
        })
    }

    const linuxTest = process.platform === "linux" ? test : test.skip

    linuxTest("reloads an open note after replacement of an intermediate folder", async () => {
        const { folder, notePath, noteHeader, editor } = await openFolderNote(["work", "project", "inbox"])

        await fs.rename(path.dirname(folder), path.join(tmpRoot, "previous-project"))
        await fs.mkdir(folder, { recursive: true })
        await fs.writeFile(notePath, noteHeader + "Restored nested note")
        await expect(editor).toContainText("Restored nested note")

        await fs.writeFile(notePath, noteHeader + "Edited nested note")
        await expect(editor).toContainText("Edited nested note")
    })

    linuxTest("reloads readable notes when a replacement folder contains an unreadable note", async () => {
        const { folder, notePath, noteHeader, editor } = await openFolderNote()
        const siblingHeader = noteHeader.replace("Folder note", "Sibling note")
        await fs.writeFile(path.join(folder, "sibling.txt"), siblingHeader + "Original sibling")
        await page.evaluate(() => window._heynote_buffer_tree.updateBuffers())
        await page.getByRole("treeitem", { name: "Sibling note", exact: true }).click()
        await expect(editor).toContainText("Original sibling")

        const restored = path.join(tmpRoot, "restored")
        await fs.mkdir(path.join(restored, "note.txt"), { recursive: true })
        await expect(fs.readFile(path.join(restored, "note.txt"), "utf8")).rejects.toMatchObject({ code: "EISDIR" })
        await fs.writeFile(path.join(restored, "sibling.txt"), siblingHeader + "Restored sibling")
        await fs.rename(folder, path.join(tmpRoot, "previous-work"))
        await fs.rename(restored, folder)
        try {
            await expect(editor).toContainText("Restored sibling")
        } finally {
            await fs.rmdir(notePath)
            await fs.writeFile(notePath, noteHeader + "Original content")
        }
    })

    test("deletes empty folder from buffer-tree flow", async () => {
        await ensureLeftPanelVisible()

        const deletePath = path.join(userDataDir, "notes", "delete-me")
        await fs.mkdir(deletePath)

        await expect.poll(async () => {
            return await fs.stat(deletePath).then((stat) => stat.isDirectory()).catch(() => false)
        }).toBe(true)

        await page.evaluate(() => {
            window._heynote_buffer_tree.refreshDirectoryList()
        })
        await expect(page.locator(".buffer-tree .folder", { hasText: "delete-me" })).toBeVisible()

        await electronApp.evaluate(({ BrowserWindow }) => {
            BrowserWindow.getAllWindows()[0].webContents.send("bufferTree:deleteDirectory", "delete-me")
        })

        await expect.poll(async () => {
            return await fs.stat(deletePath).then(() => true).catch(() => false)
        }).toBe(false)

        await expect(page.locator(".buffer-tree .folder", { hasText: "delete-me" })).toHaveCount(0)
    })
})
