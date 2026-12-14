import { defineStore } from 'pinia'
import {
    LIBRARY_SEARCH_CANCEL,
    LIBRARY_SEARCH_DONE,
    LIBRARY_SEARCH_ERROR,
    LIBRARY_SEARCH_MATCH,
    LIBRARY_SEARCH_START,
} from "@/src/common/constants"
import { isLibrarySearchQueryLongEnough } from "@/src/common/library-search-query.js"

const REFRESH_DELAY = 100
let refreshTimer = null

const defaultLibrarySearchSettings = {
    caseSensitive: false,
    wholeWord: false,
    regexp: false,
}

export const useSearchStore = defineStore("search", {
    state: () => {
        const librarySearchSettings = {
            ...defaultLibrarySearchSettings,
            ...(window.heynote.settings.librarySearchSettings || {}),
        }
        return {
            results: [],
            resultBufferIndex: {},
            query: "",
            caseSensitive: librarySearchSettings.caseSensitive === true,
            wholeWord: librarySearchSettings.wholeWord === true,
            regexp: librarySearchSettings.regexp === true,
            searching: false,
            error: null,
            searchId: 0,
            listenersInitialized: false,
            pendingMatches: [],
            flushScheduled: false,
            selectedResultRow: null,
            panelActive: false,
            // A refresh reruns the current query in the background and swaps the
            // results in when it finishes, so the visible list never flashes empty.
            refreshSearchId: null,
            stagedResults: [],
            stagedResultBufferIndex: {},
        }
    },

    actions: {
        initializeSearchListeners() {
            if (this.listenersInitialized) {
                return
            }
            this.listenersInitialized = true
            window.heynote.mainProcess.on(LIBRARY_SEARCH_MATCH, (event, match) => {
                if (match.searchId !== this.searchId) {
                    return
                }
                this.queueMatch(match)
            })
            window.heynote.mainProcess.on(LIBRARY_SEARCH_DONE, (event, payload) => {
                if (payload.searchId !== this.searchId) {
                    return
                }
                this.flushPendingMatches()
                this.commitRefresh()
                this.searching = false
            })
            window.heynote.mainProcess.on(LIBRARY_SEARCH_ERROR, (event, payload) => {
                if (payload.searchId !== this.searchId) {
                    return
                }
                this.flushPendingMatches()
                this.commitRefresh()
                this.searching = false
                this.error = payload.message || "Search failed"
            })
        },

        // Queue streamed ripgrep matches and flush them at most once per frame so
        // large result sets do not trigger a Vue update for every single match.
        queueMatch(match) {
            this.pendingMatches.push(match)
            if (this.flushScheduled) {
                return
            }
            this.flushScheduled = true
            window.requestAnimationFrame(() => {
                this.flushScheduled = false
                this.flushPendingMatches()
            })
        },

        // Move queued matches into the rendered result tree, ignoring stale
        // matches from searches that have since been cancelled or replaced.
        flushPendingMatches() {
            if (this.pendingMatches.length === 0) {
                return
            }
            const matches = this.pendingMatches
            this.pendingMatches = []
            for (const match of matches) {
                if (match.searchId !== this.searchId) {
                    continue
                }
                this.addMatch(match)
            }
        },

        // Insert one match into the grouped result structure used by the tree UI.
        // Each buffer gets one top-level result item containing all its row matches.
        addMatch(match) {
            const refreshing = match.searchId === this.refreshSearchId
            const results = refreshing ? this.stagedResults : this.results
            const bufferIndex = refreshing ? this.stagedResultBufferIndex : this.resultBufferIndex
            let resultIndex = bufferIndex[match.buffer]
            if (resultIndex === undefined) {
                resultIndex = results.length
                bufferIndex[match.buffer] = resultIndex
                results.push({
                    buffer: match.buffer,
                    matches: [],
                })
            }
            results[resultIndex].matches.push({
                line: match.line,
                displayLine: match.displayLine,
                lineNumber: match.lineNumber,
                submatches: match.submatches || [],
                displaySubmatches: match.displaySubmatches || [],
            })
        },

        selectResultRow(row) {
            this.selectedResultRow = row
        },

        selectMatch(match) {
            this.selectResultRow({
                type: "match",
                buffer: match.buffer,
                lineNumber: match.lineNumber,
                line: match.line,
            })
        },

        selectBuffer(buffer) {
            this.selectResultRow({
                type: "buffer",
                buffer,
            })
        },

        search(query) {
            this.initializeSearchListeners()
            this.clearScheduledRefresh()
            this.query = query
            this.searchId++
            this.results = []
            this.resultBufferIndex = {}
            this.pendingMatches = []
            this.selectedResultRow = null
            this.error = null
            this.resetRefresh()

            if (!isLibrarySearchQueryLongEnough(query)) {
                this.searching = false
                Promise.resolve(window.heynote.mainProcess.invoke(LIBRARY_SEARCH_CANCEL)).catch(() => {})
                return
            }

            this.startSearch()
        },

        setPanelActive(active) {
            this.panelActive = active
            if (!active) {
                this.clearScheduledRefresh()
            }
        },

        // Called after notes are written, moved or deleted from within the app, so
        // that an open Workspace Search does not keep showing stale previews.
        scheduleRefresh() {
            if (!this.panelActive || !isLibrarySearchQueryLongEnough(this.query)) {
                return
            }
            this.clearScheduledRefresh()
            refreshTimer = setTimeout(() => {
                refreshTimer = null
                this.refresh()
            }, REFRESH_DELAY)
        },

        clearScheduledRefresh() {
            if (refreshTimer !== null) {
                clearTimeout(refreshTimer)
                refreshTimer = null
            }
        },

        refresh() {
            if (!this.panelActive || !isLibrarySearchQueryLongEnough(this.query)) {
                return
            }
            this.initializeSearchListeners()
            this.searchId++
            this.pendingMatches = []
            this.refreshSearchId = this.searchId
            this.stagedResults = []
            this.stagedResultBufferIndex = {}
            this.startSearch()
        },

        resetRefresh() {
            this.refreshSearchId = null
            this.stagedResults = []
            this.stagedResultBufferIndex = {}
        },

        commitRefresh() {
            if (this.refreshSearchId !== this.searchId) {
                return
            }
            const selectedResultRow = this.findRefreshedSelection(this.selectedResultRow)
            this.results = this.stagedResults
            this.resultBufferIndex = this.stagedResultBufferIndex
            this.error = null
            this.selectedResultRow = selectedResultRow
            this.resetRefresh()
        },

        // Keep the selected row selected across a refresh when it still exists.
        // An unchanged line that moved is followed by its text only when that text
        // is unique in the note, otherwise the row at the same line number is kept
        // (it was edited in place), so a duplicate line elsewhere is never picked.
        findRefreshedSelection(row) {
            if (!row) {
                return null
            }
            const result = this.stagedResults[this.stagedResultBufferIndex[row.buffer]]
            if (!result) {
                return null
            }
            if (row.type === "buffer") {
                return row
            }
            const previous = this.results[this.resultBufferIndex[row.buffer]]
            const previousTextCount = previous ? previous.matches.filter((m) => m.line === row.line).length : 0
            const sameText = result.matches.filter((m) => m.line === row.line)
            const match = result.matches.find((m) => m.lineNumber === row.lineNumber && m.line === row.line) ||
                (previousTextCount === 1 && sameText.length === 1 ? sameText[0] : null) ||
                result.matches.find((m) => m.lineNumber === row.lineNumber)
            if (!match) {
                return null
            }
            return {
                type: "match",
                buffer: row.buffer,
                lineNumber: match.lineNumber,
                line: match.line,
            }
        },

        startSearch() {
            const searchId = this.searchId
            this.searching = true
            Promise.resolve(window.heynote.mainProcess.invoke(LIBRARY_SEARCH_START, {
                searchId,
                query: this.query,
                caseSensitive: this.caseSensitive,
                wholeWord: this.wholeWord,
                regexp: this.regexp,
            })).catch((error) => {
                if (searchId !== this.searchId) {
                    return
                }
                this.searching = false
                this.error = error.message || "Search failed"
                this.resetRefresh()
            })
        },

        cancelActiveSearch() {
            this.clearScheduledRefresh()
            this.resetRefresh()
            this.searchId++
            this.searching = false
            this.pendingMatches = []
            this.selectedResultRow = null
            Promise.resolve(window.heynote.mainProcess.invoke(LIBRARY_SEARCH_CANCEL)).catch(() => {})
        },
    },
})
