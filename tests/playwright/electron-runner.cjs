const fs = require("node:fs")
const path = require("node:path")
const { app, screen } = require("electron")

if (process.env.HEYNOTE_TEST_USER_DATA_DIR) {
    app.setPath('userData', process.env.HEYNOTE_TEST_USER_DATA_DIR)
}

if (process.env.HEYNOTE_TEST_POSITION_AT_LOWER_RIGHT) {
    app.whenReady().then(() => {
        const configPath = path.join(app.getPath("userData"), "config.json")
        const config = JSON.parse(fs.readFileSync(configPath, "utf8"))
        const { x, y, width, height } = screen.getPrimaryDisplay().workArea
        config.windowConfig.x = x + width - config.windowConfig.width - 10
        config.windowConfig.y = y + height - config.windowConfig.height - 10
        fs.writeFileSync(configPath, JSON.stringify(config))
    })
}

require(path.join(process.cwd(), 'dist-electron', 'main', 'index.js'))
