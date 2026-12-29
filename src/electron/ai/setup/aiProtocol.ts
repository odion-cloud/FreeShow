import { app, protocol } from "electron"
import fs from "fs"
import path from "path"
import { Readable } from "stream"

export const AI_PROTOCOL_SCHEME = "freeshow-ai"

const MIME_BY_EXT: Record<string, string> = {
    ".mjs": "text/javascript; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".wasm": "application/wasm",
    ".json": "application/json; charset=utf-8",
    ".bin": "application/octet-stream",
    ".onnx": "application/octet-stream",
    ".ort": "application/octet-stream",
    ".data": "application/octet-stream",
    ".tflite": "application/octet-stream",
    ".tstt": "application/octet-stream",
    ".txt": "text/plain; charset=utf-8"
}

export function registerAiProtocol() {
    const binRoot = path.resolve(app.getPath("userData"), "bin")

    protocol.handle(AI_PROTOCOL_SCHEME, async (request) => {
        try {
            const parsed = new URL(request.url)
            if (parsed.hostname !== "bin") {
                return new Response("Not found", { status: 404 })
            }

            const relPath = decodeURIComponent(parsed.pathname).replace(/^\/+/, "")
            const resolved = path.resolve(binRoot, relPath)
            if (!resolved.startsWith(binRoot + path.sep) && resolved !== binRoot) {
                return new Response("Forbidden", { status: 403 })
            }

            const stat = await fs.promises.stat(resolved).catch(() => null)
            if (!stat || !stat.isFile()) {
                return new Response("Not found", { status: 404 })
            }

            const ext = path.extname(resolved).toLowerCase()
            const mimeType = MIME_BY_EXT[ext] || "application/octet-stream"
            const headers = new Headers({
                "Content-Type": mimeType,
                "Content-Length": String(stat.size),
                "Access-Control-Allow-Origin": "*",
                "Cross-Origin-Resource-Policy": "cross-origin",
                "Cache-Control": "no-cache"
            })

            if (request.method === "HEAD") {
                return new Response(null, { status: 200, headers })
            }

            const nodeStream = fs.createReadStream(resolved)
            const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream
            return new Response(webStream, { status: 200, headers })
        } catch (err) {
            console.error("[AI Protocol] Failed to serve local AI asset:", err)
            return new Response("Internal error", { status: 500 })
        }
    })
}

