import type WebSocket from "ws"

export type AiRealtimeChannel = "stt_transcript" | "stt_status" | "ai_queue" | "ai_notes" | "ai_activity" | "ai_projection"

export interface AiRealtimePacket<T = any> {
    type: AiRealtimeChannel
    seq: number
    ts: number
    data: T
}

const DEFAULT_AI_WS_PORT = 5514
const MAX_BACKLOG_ACTIVITY = 40

class AiRealtimeHub {
    private wss: any = null
    private port = 0
    private seq = 0
    private starting: Promise<number> | null = null
    private latestSnapshot: Partial<Record<AiRealtimeChannel, AiRealtimePacket>> = {}
    private recentActivity: AiRealtimePacket[] = []

    async start(): Promise<number> {
        if (this.wss && this.port > 0) return this.port
        if (this.starting) return this.starting

        this.starting = new Promise<number>((resolve) => {
            try {
                const { WebSocketServer } = require("ws")
                const tryBind = (candidatePort: number) => {
                    const server = new WebSocketServer({
                        host: "127.0.0.1",
                        port: candidatePort,
                        perMessageDeflate: false
                    })

                    server.once("listening", () => {
                        const addr = server.address()
                        this.port = typeof addr === "object" && addr ? addr.port : candidatePort
                        this.wss = server
                        this.attachHandlers(server)
                        console.info(`[AI-WS] Real-time AI WebSocket listening on ws://127.0.0.1:${this.port}`)
                        resolve(this.port)
                    })

                    server.once("error", (err: any) => {
                        try {
                            server.close()
                        } catch {}
                        if (err?.code === "EADDRINUSE" && candidatePort === DEFAULT_AI_WS_PORT) {
                            tryBind(0)
                        } else {
                            console.warn("[AI-WS] Could not start real-time WebSocket server:", err?.message || err)
                            this.port = 0
                            resolve(0)
                        }
                    })
                }

                tryBind(DEFAULT_AI_WS_PORT)
            } catch (err) {
                console.warn("[AI-WS] WebSocket module unavailable:", err)
                resolve(0)
            }
        })

        return this.starting
    }

    getPort(): number {
        return this.port
    }

    broadcast<T = any>(type: AiRealtimeChannel, data: T): void {
        const packet: AiRealtimePacket<T> = {
            type,
            seq: ++this.seq,
            ts: Date.now(),
            data
        }

        if (type === "ai_activity") {
            this.recentActivity.unshift(packet)
            if (this.recentActivity.length > MAX_BACKLOG_ACTIVITY) this.recentActivity.length = MAX_BACKLOG_ACTIVITY
        } else {
            this.latestSnapshot[type] = packet
        }

        if (!this.wss?.clients?.size) return

        const payload = JSON.stringify(packet)
        for (const client of this.wss.clients as Set<WebSocket>) {
            if (client.readyState === 1) {
                try {
                    client.send(payload)
                } catch {}
            }
        }
    }

    close(): void {
        if (!this.wss) return
        try {
            for (const client of this.wss.clients as Set<WebSocket>) {
                try {
                    client.terminate()
                } catch {}
            }
            this.wss.close()
        } catch {}
        this.wss = null
        this.port = 0
        this.starting = null
    }

    private attachHandlers(server: any) {
        server.on("connection", (ws: WebSocket) => {
            try {
                // Hydrate newly connected panels/companion clients with latest snapshots immediately
                const snapshots = Object.values(this.latestSnapshot)
                if (snapshots.length || this.recentActivity.length) {
                    ws.send(
                        JSON.stringify({
                            type: "snapshot",
                            ts: Date.now(),
                            snapshots,
                            activity: this.recentActivity
                        })
                    )
                }
            } catch {}

            ws.on("message", (raw: Buffer | string) => {
                try {
                    const parsed = JSON.parse(String(raw))
                    if (parsed?.type && parsed.data !== undefined) {
                        this.broadcast(parsed.type, parsed.data)
                    }
                } catch {}
            })
        })
    }
}

export const aiRealtimeHub = new AiRealtimeHub()

export function startAiRealtimeServer(): Promise<number> {
    return aiRealtimeHub.start()
}

export function closeAiRealtimeServer(): void {
    aiRealtimeHub.close()
}

