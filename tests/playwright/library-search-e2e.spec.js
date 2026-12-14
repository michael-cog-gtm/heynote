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

function createBufferContent(name, content) {
    return JSON.stringify({
        formatVersion: "2.0.0",
        name,
    }) + `\n∞∞∞text-a;created=2026-01-01T00:00:00.000Z\n${content}`
}

test.describe("workspace search e2e", { tag: "@e2e" }, () => {
    let electronApp
    let page
    let tmpRoot
    let userDataDir
    let notesDir

    test.beforeEach(async () => {
        test.setTimeout(60000)
        await ensureElectronBuild()
        tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "heynote-library-search-e2e-"))
        userDataDir = path.join(tmpRoot, "user-data")
        notesDir = path.join(userDataDir, "notes")
        await fs.mkdir(notesDir, { recursive: true })
        await fs.writeFile(path.join(notesDir, "project.txt"), createBufferContent("Project Note", [
            "alpha zebratoken one",
            "beta zebratoken two",
        ].join("\n")))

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

    test("refreshes result previews after replace-all in the matched note is saved", async () => {
        if ((await page.locator(".left-panel").count()) === 0) {
            await page.locator(".status .status-block.sidebar").click()
        }
        await page.getByRole("button", { name: "Search" }).click()
        const searchInput = page.locator(".search-container input.search-query")
        await searchInput.fill("zebratoken")
        await expect(page.locator(".result-summary")).toContainText("2 results in 1 buffers")

        await page.locator(".result-container .match", { hasText: "alpha" }).click()
        await expect.poll(() => page.evaluate(() => window._heynote_editor.path)).toBe("project.txt")
        await expect.poll(() => page.evaluate(() => window._heynote_editor.contentLoaded)).toBe(true)

        await page.locator(".cm-content", { hasText: "beta zebratoken two" }).click()
        await page.locator("body").press("ControlOrMeta+f")
        await page.locator(".search-panel .expand-button").click()
        await page.locator(".search-panel input[main-field]").fill("zebratoken one")
        await page.locator(".search-panel .replace input[type='text']").fill("zebratoken replaced")
        await page.locator(".search-panel .button.replace-all").click()

        await expect.poll(async () => {
            return await fs.readFile(path.join(notesDir, "project.txt"), "utf8")
        }, { timeout: 10000 }).toContain("alpha zebratoken replaced")

        await expect(page.locator(".result-container .match", { hasText: "zebratoken replaced" })).toHaveCount(1)
        await expect(page.locator(".result-container .match", { hasText: "zebratoken one" })).toHaveCount(0)
        await expect(page.locator(".result-summary")).toContainText("2 results in 1 buffers")
        await expect(searchInput).toHaveValue("zebratoken")
    })
})
