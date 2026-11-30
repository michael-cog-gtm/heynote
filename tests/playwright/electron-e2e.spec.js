import { test as base, expect, _electron as electron } from "@playwright/test"
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { FileLibrary } from '../../electron/main/file-library'

import { HeynotePage } from "./test-utils.js"
import { parseImagesFromString } from "../../src/editor/image/image-parsing.js"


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


const test = base.extend({
    initialWindowConfig: [undefined, { option: true }],
    positionInitialWindowAtLowerRight: [false, { option: true }],
})

test.describe('electron app', { tag: "@e2e" }, () => {
    test.describe.configure({ mode: 'serial' });
    test.skip(({ browserName }) => browserName !== 'chromium', 'Electron runs only once under chromium')

    /**@type{HeynotePage}*/
    let heynotePage
    let electronApp
    let tmpRoot
    let userDataDir
    let page

    test.beforeEach(async ({ initialWindowConfig, positionInitialWindowAtLowerRight }) => {
        test.setTimeout(60000)
        await ensureElectronBuild()
        tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'heynote-e2e-'))
        userDataDir = path.join(tmpRoot, 'user-data')
        await fs.mkdir(userDataDir)
        if (initialWindowConfig) {
            await fs.writeFile(path.join(userDataDir, "config.json"), JSON.stringify({
                windowConfig: initialWindowConfig,
            }))
        }

        electronApp = await electron.launch({
            args: ['--no-sandbox', 'tests/playwright/electron-runner.cjs'],
            env: {
                ...process.env,
                HEYNOTE_TEST_USER_DATA_DIR: userDataDir,
                HEYNOTE_TEST_POSITION_AT_LOWER_RIGHT: positionInitialWindowAtLowerRight ? "1" : undefined,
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

    test.describe("minimum window size", () => {
        test.use({ initialWindowConfig: { width: 100, height: 100 } })

        test.describe("saved bounds at the lower-right corner", () => {
            test.use({ positionInitialWindowAtLowerRight: true })

            test("restores the enlarged window fully inside the primary display's work area", async ({}, testInfo) => {
                await expect(page.locator(".status-block.settings")).toBeVisible()
                const width = 680
                const height = 480
                await expect.poll(() => electronApp.evaluate(({ BrowserWindow }) =>
                    BrowserWindow.getAllWindows()[0].getSize()
                ), { timeout: 5000 }).toEqual([width, height])

                const usesWayland = await electronApp.evaluate(({ app }) => {
                    if (process.platform !== "linux") {
                        return false
                    }
                    const ozonePlatform = app.commandLine.getSwitchValue("ozone-platform")
                    if (ozonePlatform && ozonePlatform !== "auto") {
                        return ozonePlatform === "wayland"
                    }
                    return process.env.XDG_SESSION_TYPE === "wayland"
                })
                if (usesWayland) {
                    testInfo.annotations.push({
                        type: "note",
                        description: "Absolute window coordinates are not reliable on native Wayland.",
                    })
                    return
                }

                const workArea = await electronApp.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)
                const x = workArea.x + workArea.width - width
                const y = workArea.y + workArea.height - height

                expect(x).toBeGreaterThanOrEqual(workArea.x)
                expect(y).toBeGreaterThanOrEqual(workArea.y)
                await expect.poll(() => electronApp.evaluate(({ BrowserWindow }) =>
                    BrowserWindow.getAllWindows()[0].getBounds()
                ), { timeout: 5000 }).toEqual({ x, y, width, height })
            })
        })

        test("keeps Settings usable after restoring and resizing the window", async () => {
            const minimumSize = [680, 480]
            const getWindowSize = () => electronApp.evaluate(({ BrowserWindow }) =>
                BrowserWindow.getAllWindows()[0].getSize()
            )
            const setWindowSize = (size) => electronApp.evaluate(({ BrowserWindow }, size) => {
                BrowserWindow.getAllWindows()[0].setSize(...size)
            }, size)

            await expect.poll(getWindowSize).toEqual(minimumSize)
            expect(await electronApp.evaluate(({ BrowserWindow }) =>
                BrowserWindow.getAllWindows()[0].getMinimumSize()
            )).toEqual(minimumSize)
            await setWindowSize([940, 720])
            await expect.poll(getWindowSize).toEqual([940, 720])
            await setWindowSize([100, 100])
            await expect.poll(getWindowSize).toEqual(minimumSize)

            await page.locator(".status-block.settings").click()
            const dialog = page.locator(".overlay .settings > .dialog")
            const content = dialog.locator(".settings-content")
            const closeButton = dialog.getByRole("button", { name: "Close" })
            await expect(dialog.getByRole("heading", { name: "Settings", exact: true })).toBeInViewport({ ratio: 1 })
            for (const tab of ["General", "Editing", "Appearance", "Key Bindings", "Updates"]) {
                await dialog.getByText(tab, { exact: true }).click()
                await expect.poll(() => content.evaluate(el => el.scrollTop)).toBe(0)
                await expect.poll(() => content.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
                await expect(closeButton).toBeInViewport({ ratio: 1 })
                await expect.poll(() => dialog.evaluate(el => el.scrollHeight === el.clientHeight && el.scrollTop === 0)).toBe(true)
                if (tab === "Appearance") {
                    expect(await content.evaluate(el => {
                        el.scrollTop = 100
                        return el.scrollTop
                    })).toBeGreaterThan(0)
                }
            }
            await expect(closeButton).toBeInViewport({ ratio: 1 })
            await closeButton.click()
            await expect(dialog).toBeHidden()
        })
    })
})
