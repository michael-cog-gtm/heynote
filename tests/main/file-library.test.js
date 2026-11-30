import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { app, ipcMain } from "electron"

import { SCRATCH_FILE_NAME } from "../../src/common/constants.js"

vi.mock("electron", () => ({
    app: { quit: vi.fn(), getPath: vi.fn() },
    ipcMain: { handle: vi.fn() },
    dialog: { showOpenDialog: vi.fn() },
}))

vi.mock("../../electron/config.js", () => ({
    default: { get: vi.fn(() => "") },
}))

const getImgReferencesMock = vi.fn(async () => [])

const loadFileLibrary = async ({ mockRipgrep = false } = {}) => {
    vi.resetModules()
    if (mockRipgrep) {
        vi.doMock("../../electron/main/ripgrep.js", () => ({
            searchLibrary: vi.fn(),
            getImgReferences: (...args) => getImgReferencesMock(...args),
        }))
    } else {
        vi.unmock("../../electron/main/ripgrep.js")
    }
    return await import("../../electron/main/file-library.js")
}

const makeTempDir = () =>
    fs.mkdtempSync(path.join(os.tmpdir(), "heynote-file-library-"))

describe("FileLibrary", () => {
    let tmpDir = ""
    let library = null

    beforeEach(() => {
        tmpDir = makeTempDir()
        getImgReferencesMock.mockClear()
    })

    afterEach(() => {
        if (library) {
            library.close()
            library = null
        }
        fs.rmSync(tmpDir, { recursive: true, force: true })
    })

    it("creates the scratch file if missing", async () => {
        const { FileLibrary } = await loadFileLibrary()
        library = new FileLibrary(tmpDir, {})
        const scratchPath = path.join(tmpDir, SCRATCH_FILE_NAME)
        expect(fs.existsSync(scratchPath)).toBe(true)
    })

    it("creates, loads, and saves notes", async () => {
        const { FileLibrary } = await loadFileLibrary()
        library = new FileLibrary(tmpDir, {})
        await library.create("note.txt", "hello")
        const content = await library.load("note.txt")
        expect(content).toBe("hello")

        await library.save("note.txt", "updated")
        const updated = fs.readFileSync(path.join(tmpDir, "note.txt"), "utf8")
        expect(updated).toBe("updated")
    })

    it("writes a closed note's pending save to disk before quitting", async () => {
        const { FileLibrary, setCurrentFileLibrary, setupFileLibraryEventHandlers } = await loadFileLibrary()
        library = new FileLibrary(tmpDir, {})
        const notePath = "note.txt"
        const fullPath = path.join(tmpDir, notePath)
        await library.create(notePath, "original")
        await library.load(notePath)
        const { promise: writeGate, resolve: releaseWrite } = Promise.withResolvers()
        const write = library.jetpack.write.bind(library.jetpack)
        vi.spyOn(library.jetpack, "write").mockImplementationOnce(async (...args) => {
            await writeGate
            return write(...args)
        })
        setCurrentFileLibrary(library)
        ipcMain.handle.mockClear()
        app.quit.mockReset()
        app.quit.mockImplementationOnce(() => {
            expect(fs.readFileSync(fullPath, "utf8")).toBe("last edit")
        })
        setupFileLibraryEventHandlers()
        const handlers = new Map(ipcMain.handle.mock.calls)
        const save = handlers.get("buffer:save")(null, notePath, "last edit")
        await handlers.get("buffer:close")(null, notePath)
        const quit = handlers.get("buffer:saveAndQuit")(null, [])

        releaseWrite()
        await Promise.all([save, quit])

        expect(app.quit).toHaveBeenCalledOnce()
    })

    it("moves and deletes notes", async () => {
        const { FileLibrary } = await loadFileLibrary()
        library = new FileLibrary(tmpDir, {})
        await library.create("note.txt", "content")
        await library.move("note.txt", "moved.txt")

        expect(fs.existsSync(path.join(tmpDir, "note.txt"))).toBe(false)
        expect(fs.existsSync(path.join(tmpDir, "moved.txt"))).toBe(true)

        await library.delete("moved.txt")
        expect(fs.existsSync(path.join(tmpDir, "moved.txt"))).toBe(false)
    })

    it("creates directories recursively", async () => {
        const { FileLibrary } = await loadFileLibrary()
        library = new FileLibrary(tmpDir, {})

        await library.createDirectory(path.join("a", "b", "c"))

        expect(fs.existsSync(path.join(tmpDir, "a"))).toBe(true)
        expect(fs.existsSync(path.join(tmpDir, "a", "b"))).toBe(true)
        expect(fs.existsSync(path.join(tmpDir, "a", "b", "c"))).toBe(true)
    })

    it("detects whether a directory is empty", async () => {
        const { FileLibrary } = await loadFileLibrary()
        library = new FileLibrary(tmpDir, {})

        await library.createDirectory("empty-dir")
        expect(await library.isDirectoryEmpty("empty-dir")).toBe(true)

        await library.create(path.join("empty-dir", "note.txt"), "content")
        expect(await library.isDirectoryEmpty("empty-dir")).toBe(false)

        expect(await library.isDirectoryEmpty("missing-dir")).toBe(false)
    })

    it("deletes only empty directories", async () => {
        const { FileLibrary } = await loadFileLibrary()
        library = new FileLibrary(tmpDir, {})

        await library.createDirectory("to-delete")
        await library.deleteDirectory("to-delete")
        expect(fs.existsSync(path.join(tmpDir, "to-delete"))).toBe(false)

        await library.createDirectory("non-empty")
        await library.create(path.join("non-empty", "note.txt"), "content")
        await expect(library.deleteDirectory("non-empty")).rejects.toThrow(
            "Directory is not empty: non-empty"
        )
    })

    it("rejects deleting the scratch file", async () => {
        const { FileLibrary } = await loadFileLibrary()
        library = new FileLibrary(tmpDir, {})
        await expect(library.delete(SCRATCH_FILE_NAME)).rejects.toThrow(
            "Can't delete scratch file"
        )
    })

    it("returns metadata from getList", async () => {
        const { FileLibrary } = await loadFileLibrary()
        library = new FileLibrary(tmpDir, {})
        const metadata = { name: "Test Note", tags: ["a", "b"] }
        const note = `${JSON.stringify(metadata)}\n∞∞∞text\nbody`

        await fs.promises.writeFile(path.join(tmpDir, "meta.txt"), note, "utf8")
        await fs.promises.writeFile(
            path.join(tmpDir, "plain.txt"),
            "no metadata",
            "utf8"
        )

        const list = await library.getList()
        expect(list["meta.txt"]).toEqual(metadata)
        expect(list["plain.txt"]).toBeNull()
    })

    it("detects changes with NoteBuffer.loadIfChanged", async () => {
        const { FileLibrary, NoteBuffer } = await loadFileLibrary()
        library = new FileLibrary(tmpDir, {})
        const fullPath = path.join(tmpDir, "change.txt")
        await fs.promises.writeFile(fullPath, "first", "utf8")

        const buffer = new NoteBuffer({ fullPath, library })
        await buffer.load()
        expect(await buffer.loadIfChanged()).toBeNull()

        await fs.promises.writeFile(fullPath, "second", "utf8")
        expect(await buffer.loadIfChanged()).toBe("second")
    })

    it("removes unreferenced images older than a day when references exist", async () => {
        const { FileLibrary } = await loadFileLibrary()
        const imagesDir = path.join(tmpDir, ".images")
        await fs.promises.mkdir(imagesDir)

        const referencedImage = "keep.png"
        const orphanImage = "delete.png"
        await fs.promises.writeFile(path.join(imagesDir, referencedImage), "")
        await fs.promises.writeFile(path.join(imagesDir, orphanImage), "")

        const noteContent = `<∞img;id=1;file=heynote-file://image/${referencedImage};w=1;h=1∞>`
        await fs.promises.writeFile(path.join(tmpDir, "note.txt"), noteContent)

        library = new FileLibrary(tmpDir, {})
        const oldTime = new Date(Date.now() - 1000 * 60 * 60 * 25)
        await fs.promises.utimes(
            path.join(imagesDir, orphanImage),
            oldTime,
            oldTime
        )

        await library.removeUnreferencedImages()

        expect(fs.existsSync(path.join(imagesDir, referencedImage))).toBe(true)
        expect(fs.existsSync(path.join(imagesDir, orphanImage))).toBe(false)
    })

    it("keeps unreferenced images when no references exist", async () => {
        const { FileLibrary } = await loadFileLibrary()
        const imagesDir = path.join(tmpDir, ".images")
        await fs.promises.mkdir(imagesDir)

        const orphanImage = "keep.png"
        await fs.promises.writeFile(path.join(imagesDir, orphanImage), "")
        const oldTime = new Date(Date.now() - 1000 * 60 * 60 * 25)
        await fs.promises.utimes(
            path.join(imagesDir, orphanImage),
            oldTime,
            oldTime
        )

        library = new FileLibrary(tmpDir, {})
        await library.removeUnreferencedImages()

        expect(fs.existsSync(path.join(imagesDir, orphanImage))).toBe(true)
    })

    it("keeps images when ripgrep fails", async () => {
        const { FileLibrary } = await loadFileLibrary({ mockRipgrep: true })
        const imagesDir = path.join(tmpDir, ".images")
        await fs.promises.mkdir(imagesDir)

        const orphanImage = "keep.png"
        await fs.promises.writeFile(path.join(imagesDir, orphanImage), "")

        getImgReferencesMock.mockRejectedValueOnce(new Error("rg failed"))

        library = new FileLibrary(tmpDir, {})
        await library.removeUnreferencedImages()

        expect(fs.existsSync(path.join(imagesDir, orphanImage))).toBe(true)
    })
})
