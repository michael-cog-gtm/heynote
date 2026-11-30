import { describe, expect, it } from "vitest"

import { ensureWindowBoundsVisible, restoreWindowBounds } from "../../electron/main/window-bounds"

const displays = [
    {
        bounds: { x: 0, y: 0, width: 1440, height: 900 },
        workArea: { x: 0, y: 25, width: 1440, height: 875 },
    },
    {
        bounds: { x: 1440, y: 0, width: 1920, height: 1080 },
        workArea: { x: 1440, y: 0, width: 1920, height: 1040 },
    },
]

describe("ensureWindowBoundsVisible", () => {
    it("keeps bounds that are visible on an attached display", () => {
        const bounds = { x: 1600, y: 100, width: 940, height: 720 }

        expect(ensureWindowBoundsVisible(bounds, displays)).toEqual(bounds)
    })

    it("moves off-screen bounds onto the nearest remaining display", () => {
        const bounds = { x: 3600, y: 100, width: 940, height: 720 }

        expect(ensureWindowBoundsVisible(bounds, displays)).toEqual({
            x: 2420,
            y: 100,
            width: 940,
            height: 720,
        })
    })

    it("keeps bounds that are only partly visible", () => {
        const bounds = { x: -900, y: 100, width: 940, height: 720 }

        expect(ensureWindowBoundsVisible(bounds, displays)).toEqual(bounds)
    })

    it("keeps oversized bounds if any part of the window is visible", () => {
        const bounds = { x: 200, y: 100, width: 2000, height: 1200 }

        expect(ensureWindowBoundsVisible(bounds, displays)).toEqual(bounds)
    })

    it("shrinks off-screen bounds that are larger than the target work area", () => {
        const bounds = { x: 3600, y: 100, width: 2000, height: 1200 }

        expect(ensureWindowBoundsVisible(bounds, displays)).toEqual({
            x: 1440,
            y: 0,
            width: 1920,
            height: 1040,
        })
    })

    it("leaves unpositioned bounds unchanged", () => {
        const bounds = { width: 940, height: 720 }

        expect(ensureWindowBoundsVisible(bounds, displays)).toEqual(bounds)
    })
})

describe("restoreWindowBounds", () => {
    const minimumSize = { width: 680, height: 480 }
    const primaryDisplay = displays[0]

    it("fits a growing window into its display's work area at the lower-right corner", () => {
        const bounds = { x: 3260, y: 950, width: 100, height: 80 }

        expect(restoreWindowBounds(bounds, minimumSize, displays, primaryDisplay)).toEqual({
            x: 2680,
            y: 560,
            ...minimumSize,
        })
    })

    it("centers a growing window on the primary display when only a strip overlaps", () => {
        const bounds = { x: 3340, y: 1020, width: 160, height: 100 }

        expect(restoreWindowBounds(bounds, minimumSize, displays, primaryDisplay)).toEqual({
            x: 380,
            y: 223,
            ...minimumSize,
        })
    })

    it("centers a growing window on the primary display when it outgrows its saved display", () => {
        const smallDisplay = {
            bounds: { x: -600, y: 0, width: 600, height: 480 },
            workArea: { x: -600, y: 25, width: 600, height: 455 },
        }
        const bounds = { x: -500, y: 50, width: 400, height: 400 }

        expect(restoreWindowBounds(bounds, minimumSize, [smallDisplay, ...displays], primaryDisplay)).toEqual({
            x: 380,
            y: 223,
            ...minimumSize,
        })
    })

    it("preserves partially visible bounds at or above the minimum size", () => {
        const bounds = { x: 2750, y: 420, width: 940, height: 720 }

        expect(restoreWindowBounds(bounds, minimumSize, displays, primaryDisplay)).toEqual(bounds)
    })

    it("fits a growing window with an oversized saved dimension onto the primary display", () => {
        const bounds = { x: 3340, y: 100, width: 1600, height: 100 }

        expect(restoreWindowBounds(bounds, minimumSize, displays, primaryDisplay)).toEqual({
            x: 0,
            y: 223,
            width: 1440,
            height: 480,
        })
    })
})
