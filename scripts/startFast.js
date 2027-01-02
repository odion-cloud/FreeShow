const { existsSync, readFileSync, writeFileSync } = require("fs")
const { join } = require("path")
const { spawn, execSync } = require("child_process")

const root = join(__dirname, "..")
const electronEntry = join(root, "build", "electron", "index.js")
const frontendBundle = join(root, "public", "build", "bundle.js")
const devHtmlPath = join(root, "public", "index.html")
const prodHtmlPath = join(root, "public", "index.prod.html")

if (!existsSync(electronEntry)) {
    console.log("Building Electron main process...")
    execSync("npm run build:electron:dev", { cwd: root, stdio: "inherit" })
}

if (!existsSync(frontendBundle)) {
    console.log("Building frontend production bundle...")
    execSync("npx vite build", { cwd: root, stdio: "inherit", env: { ...process.env, NODE_ENV: "production" } })
}

// Generate untracked public/index.prod.html pointing at ./build/bundle.js + ./build/bundle.css without modifying public/index.html
const devScriptPath = '<script type="module" src="/src/frontend/main.ts"></script>'
const prodHtmlPaths = '<script type="module" crossorigin src="./build/bundle.js"></script><link rel="stylesheet" href="./build/bundle.css">'
const html = readFileSync(devHtmlPath, "utf8").replace(devScriptPath, prodHtmlPaths)
writeFileSync(prodHtmlPath, html)

const env = { ...process.env, NODE_ENV: "production", FS_HTML_ENTRY: "public/index.prod.html" }
delete env.ELECTRON_RUN_AS_NODE

const electronBin = require("electron")
const child = spawn(electronBin, ["."], { cwd: root, stdio: "inherit", env })
child.on("exit", (code) => process.exit(code ?? 0))
