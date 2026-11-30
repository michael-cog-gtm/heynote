import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { execFileSync } from "node:child_process"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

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
        vi.restoreAllMocks()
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

    it("skips stale close saves and does not recreate deleted notes on autosave", async () => {
        const { FileLibrary } = await loadFileLibrary()
        library = new FileLibrary(tmpDir, {})
        await library.create("note.txt", "original")
        const original = await library.load("note.txt")
        const notePath = path.join(tmpDir, "note.txt")

        fs.writeFileSync(notePath, "external edit")
        expect(await library.saveForWindowClose("note.txt", "local edit", original)).toBe(false)
        expect(fs.readFileSync(notePath, "utf8")).toBe("external edit")

        fs.unlinkSync(notePath)
        expect(await library.saveForWindowClose("note.txt", "local edit", original)).toBe(false)
        await library.save("note.txt", "local edit")
        expect(fs.existsSync(notePath)).toBe(false)
    })

    function afterReadingNote(notePath, action) {
        const fullPath = fs.realpathSync(notePath)
        const open = fs.promises.open
        vi.spyOn(fs.promises, "open").mockImplementation(async (filePath, ...options) => {
            const handle = await open(filePath, ...options)
            if (filePath === fullPath) {
                const readFile = handle.readFile.bind(handle)
                vi.spyOn(handle, "readFile").mockImplementationOnce(async (...args) => {
                    const content = await readFile(...args)
                    await action()
                    return content
                })
            }
            return handle
        })
    }

    it.each([
        ["synced edit", false, "synced edit"],
        ["original", true, "local edit"],
    ])("rechecks the baseline after an atomic replacement with %s", async (replacementContent, saved, finalContent) => {
        const { FileLibrary } = await loadFileLibrary()
        library = new FileLibrary(tmpDir, {})
        const notePath = path.join(tmpDir, "note.txt")
        const replacement = path.join(tmpDir, "replacement.txt")
        await library.create("note.txt", "original")
        const original = await library.load("note.txt")
        fs.writeFileSync(replacement, replacementContent)
        let replaced = false
        afterReadingNote(notePath, () => {
            if (!replaced) {
                fs.renameSync(replacement, notePath)
                replaced = true
            }
        })

        expect(await library.saveForWindowClose("note.txt", "local edit", original)).toBe(saved)
        expect(fs.readFileSync(notePath, "utf8")).toBe(finalContent)
    })

    it("reports a failed close save when the note keeps being replaced with identical bytes", async () => {
        const { FileLibrary } = await loadFileLibrary()
        library = new FileLibrary(tmpDir, {})
        const notePath = path.join(tmpDir, "note.txt")
        const replacement = path.join(tmpDir, "replacement.txt")
        await library.create("note.txt", "original")
        const original = await library.load("note.txt")
        const replace = vi.fn(() => {
            fs.writeFileSync(replacement, original)
            fs.renameSync(replacement, notePath)
        })
        afterReadingNote(notePath, replace)

        await expect(library.saveForWindowClose("note.txt", "local edit", original))
            .rejects.toMatchObject({ code: "ERR_NOTE_UNSTABLE" })
        expect(replace).toHaveBeenCalledTimes(3)
        expect(fs.readFileSync(notePath, "utf8")).toBe(original)
    })

    it("rejects saves after a cached note's parent is redirected outside the library", async () => {
        const { FileLibrary } = await loadFileLibrary()
        const root = path.join(tmpDir, "library")
        const outside = path.join(tmpDir, "library-outside")
        fs.mkdirSync(root)
        fs.mkdirSync(outside)
        library = new FileLibrary(root, {})
        await library.create("folder/note.txt", "original")
        const original = await library.load("folder/note.txt")
        const externalNote = path.join(outside, "note.txt")
        fs.writeFileSync(externalNote, original)
        fs.renameSync(path.join(root, "folder"), path.join(root, "old-folder"))
        fs.symlinkSync(outside, path.join(root, "folder"), "junction")

        await expect(library.save("folder/note.txt", "local edit"))
            .rejects.toMatchObject({ code: "ERR_NOTE_OUTSIDE_LIBRARY" })
        await expect(library.saveForWindowClose("folder/note.txt", "local edit", original))
            .rejects.toMatchObject({ code: "ERR_NOTE_OUTSIDE_LIBRARY" })
        expect(fs.readFileSync(externalNote, "utf8")).toBe(original)
    })

    it.skipIf(process.platform === "win32")("rejects saves through a note symlink present at load time", async () => {
        const { FileLibrary } = await loadFileLibrary()
        library = new FileLibrary(tmpDir, {})
        await library.create("target.txt", "original")
        fs.symlinkSync("target.txt", path.join(tmpDir, "note.txt"))
        const original = await library.load("note.txt")

        await expect(library.save("note.txt", "local edit")).rejects.toMatchObject({ code: "ERR_NOTE_NOT_REGULAR" })
        await expect(library.saveForWindowClose("note.txt", "local edit", original))
            .rejects.toMatchObject({ code: "ERR_NOTE_NOT_REGULAR" })
        expect(fs.readFileSync(path.join(tmpDir, "target.txt"), "utf8")).toBe("original")
    })

    it("saves without overwriting or deleting an abandoned legacy staging file", async () => {
        const { FileLibrary } = await loadFileLibrary()
        library = new FileLibrary(tmpDir, {})
        await library.create("note.txt", "original")
        await library.load("note.txt")
        const abandoned = path.join(tmpDir, "note.txt.__new__")
        fs.writeFileSync(abandoned, "abandoned data")
        await expect(library.save("note.txt", "local edit")).resolves.toBe(true)
        expect(fs.readFileSync(abandoned, "utf8")).toBe("abandoned data")
        expect(fs.readFileSync(path.join(tmpDir, "note.txt"), "utf8")).toBe("local edit")
    })

    it.skipIf(process.platform === "win32")("does not follow a symlink at the legacy atomic staging path", async () => {
        const { FileLibrary } = await loadFileLibrary()
        library = new FileLibrary(tmpDir, {})
        await library.create("note.txt", "original")
        const original = await library.load("note.txt")
        const target = path.join(tmpDir, "target.txt")
        fs.writeFileSync(target, "untouched")
        fs.symlinkSync(target, path.join(tmpDir, "note.txt.__new__"))

        await expect(library.saveForWindowClose("note.txt", "local edit", original)).resolves.toBe(true)
        expect(fs.readFileSync(target, "utf8")).toBe("untouched")
        expect(fs.lstatSync(path.join(tmpDir, "note.txt.__new__")).isSymbolicLink()).toBe(true)
    })

    it.each(["writeFileSync", "renameSync"])("cleans up owned staging after %s fails", async (operation) => {
        const { FileLibrary } = await loadFileLibrary()
        library = new FileLibrary(tmpDir, {})
        await library.create("note.txt", "original")
        await library.load("note.txt")
        const files = fs.readdirSync(tmpDir).sort()
        const failure = new Error("staging failed")
        const stub = vi.spyOn(fs, operation).mockImplementationOnce(() => { throw failure })

        await expect(library.save("note.txt", "local edit")).rejects.toThrow(failure)
        stub.mockRestore()
        expect(fs.readdirSync(tmpDir).sort()).toEqual(files)
        expect(fs.readFileSync(path.join(tmpDir, "note.txt"), "utf8")).toBe("original")
        await expect(library.save("note.txt", "local edit")).resolves.toBe(true)
    })

    it("never publishes a stale refresh after autosave replaces the note", async () => {
        const { FileLibrary } = await loadFileLibrary()
        library = new FileLibrary(tmpDir, {})
        const notePath = path.join(tmpDir, "note.txt")
        await library.create("note.txt", "original")
        await library.load("note.txt")
        fs.writeFileSync(notePath, "older disk edit")
        const publish = vi.fn(() => true)
        afterReadingNote(notePath, () => library.save("note.txt", "new autosave"))

        expect(await library.files["note.txt"].loadIfChanged(publish)).toBeNull()
        expect(publish).not.toHaveBeenCalled()
        vi.restoreAllMocks()
        expect(await library.files["note.txt"].loadIfChanged()).toBeNull()
        expect(fs.readFileSync(notePath, "utf8")).toBe("new autosave")
    })

    it.skipIf(process.platform === "win32")("rejects non-regular notes without reading them", async () => {
        const { FileLibrary } = await loadFileLibrary()
        library = new FileLibrary(tmpDir, {})
        const notePath = path.join(tmpDir, "note.txt")
        await library.create("note.txt", "original")
        const original = await library.load("note.txt")
        fs.unlinkSync(notePath)
        execFileSync("mkfifo", [notePath])

        await expect(library.saveForWindowClose("note.txt", "local edit", original))
            .rejects.toMatchObject({ code: "ERR_NOTE_NOT_REGULAR" })
        await expect(library.save("note.txt", "local edit"))
            .rejects.toMatchObject({ code: "ERR_NOTE_NOT_REGULAR" })
        await expect(library.load("note.txt"))
            .rejects.toMatchObject({ code: "ERR_NOTE_NOT_REGULAR" })
        await expect(library.files["note.txt"].loadIfChanged()).resolves.toBeNull()
        expect(fs.statSync(notePath).isFIFO()).toBe(true)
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
