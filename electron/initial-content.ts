import os from "os";
import { getInitialContent } from "../src/common/initial-content.js"
import { NoteFormat } from "../src/common/note-format.js"

function getFirstLaunchContent(includeDevContent: boolean) {
    const note = NoteFormat.load(getInitialContent(os.platform(), includeDevContent))
    const welcomeStart = note.content.indexOf("\n", 1) + 1
    note.cursors = { ranges: [{ anchor: welcomeStart, head: welcomeStart }], main: 0 }
    return note.serialize()
}

export const initialContent = getFirstLaunchContent(false)
export const initialDevContent = getFirstLaunchContent(true)
