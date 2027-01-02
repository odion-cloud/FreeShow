const { existsSync } = require("fs")
const { join } = require("path")
const { spawn, execSync } = require("child_process")

const root = join(__dirname, "..")
const electronEntry = join(root, "build", "electron", "index.js")
const frontendBundle = join(root, "public", "build", "bundle.js")

if (!existsSync(electronEntry)) {
    console.log("Building Electron main process...")
    execSync("npm run build:electron:dev", { cwd: root, stdio: "inherit" })
}

if (!existsSync(frontendBundle)) {
    console.log("Building frontend production bundle...")
    execSync("npx vite build", { cwd: root, stdio: "inherit" })
}

const env = { ...process.env, NODE_ENV: "production" }
delete env.ELECTRON_RUN_AS_NODE

const electronBin = require("electron")
const child = spawn(electronBin, ["."], { cwd: root, stdio: "inherit", env })
child.on("exit", (code) => process.exit(code ?? 0))

