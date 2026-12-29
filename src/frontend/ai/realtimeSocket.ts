import { get, writable } from "svelte/store"
import { Main } from "../../types/IPC/Main"
import { requestMain } from "../IPC/main"
import { ai, aiActivityLog } from "../stores"

export type AiRealtimeChannel = "stt_transcript" | "stt_status" | "ai_queue" | "ai_notes" | "ai_activity" | "ai_projection"

export interface AiRealtimeMessage<T = any> {
    type: AiRealtimeChannel | "snapshot"
    seq?: number
    ts: number
    data?: T
    snapshots?: Array<{ type: AiRealtimeChannel; seq: number; ts: number; data: any }>
    activity?: Array<{ type: "ai_activity"; seq: number; ts: number; data: any }>
}

type ChannelListener = (data: any, msg: AiRealtimeMessage) => void

export const aiRealtimeConnected = writable<boolean>(false)

class AiRealtimeClient {
    private ws: WebSocket | null = null
    private connecting = false
    private reconnectTimer: ReturnType<typeof setTimeout> | null = null
    private listeners = new Map<AiRealtimeChannel, Set<ChannelListener>>()
    private port = 0
    private sendQueue: string[] = []
    private activityUnsub: (() => void) | null = null
    private lastPublishedActivityId = ""

    private isEnabled(): boolean {
        return Boolean(get(ai)?.realtimeBroadcast === true)
    }

    disconnect(): void {
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer)
            this.reconnectTimer = null
        }
        this.sendQueue = []
        this.connecting = false
        if (this.ws) {
            try {
                this.ws.close()
            } catch {}
            this.ws = null
        }
        aiRealtimeConnected.set(false)
    }

    async connect(): Promise<void> {
        if (!this.isEnabled()) {
            this.disconnect()
            return
        }
        if (!this.activityUnsub) {
            this.activityUnsub = aiActivityLog.subscribe((entries) => {
                const latest = entries?.[0]
                if (latest && latest.id !== this.lastPublishedActivityId) {
                    this.lastPublishedActivityId = latest.id
                    if (this.ws?.readyState === WebSocket.OPEN) {
                        this.publish("ai_activity", latest)
                    }
                }
            })
        }
        if (this.ws?.readyState === WebSocket.OPEN || this.connecting) return
        if (typeof WebSocket === "undefined") return
        this.connecting = true

        try {
            if (!this.port) {
                this.port = await requestMain(Main.AI_WS_PORT)
            }
            if (!this.port) {
                this.scheduleReconnect(3000)
                return
            }

            const socket = new WebSocket(`ws://127.0.0.1:${this.port}`)
            this.ws = socket

            socket.onopen = () => {
                this.connecting = false
                aiRealtimeConnected.set(true)
                while (this.sendQueue.length && socket.readyState === WebSocket.OPEN) {
                    const payload = this.sendQueue.shift()
                    if (payload) socket.send(payload)
                }
            }

            socket.onmessage = (event) => {
                try {
                    const msg = JSON.parse(String(event.data)) as AiRealtimeMessage
                    if (msg.type === "snapshot") {
                        msg.snapshots?.forEach((snap) => this.dispatch(snap.type, snap.data, msg))
                        return
                    }
                    if (msg.type) {
                        this.dispatch(msg.type as AiRealtimeChannel, msg.data, msg)
                    }
                } catch {}
            }

            socket.onerror = () => {
                aiRealtimeConnected.set(false)
            }

            socket.onclose = () => {
                if (this.ws === socket) this.ws = null
                this.connecting = false
                aiRealtimeConnected.set(false)
                this.scheduleReconnect(2000)
            }
        } catch {
            this.connecting = false
            aiRealtimeConnected.set(false)
            this.scheduleReconnect(3000)
        }
    }

    publish<T = any>(type: AiRealtimeChannel, data: T): void {
        if (!this.isEnabled()) {
            if (this.ws) this.disconnect()
            return
        }
        if (!this.ws && !this.connecting) {
            void this.connect()
        }

        const payload = JSON.stringify({ type, ts: Date.now(), data })
        if (this.ws?.readyState === WebSocket.OPEN) {
            try {
                this.ws.send(payload)
                return
            } catch {}
        }

        // Buffer brief startup frames without allowing unbounded memory growth
        this.sendQueue.push(payload)
        if (this.sendQueue.length > 24) this.sendQueue.shift()
    }

    subscribe(channel: AiRealtimeChannel, listener: ChannelListener): () => void {
        if (!this.ws && !this.connecting) {
            void this.connect()
        }
        let set = this.listeners.get(channel)
        if (!set) {
            set = new Set()
            this.listeners.set(channel, set)
        }
        set.add(listener)
        return () => {
            set?.delete(listener)
        }
    }

    private dispatch(channel: AiRealtimeChannel, data: any, rawMsg: AiRealtimeMessage) {
        const set = this.listeners.get(channel)
        if (!set?.size) return
        set.forEach((fn) => {
            try {
                fn(data, rawMsg)
            } catch {}
        })
    }

    private scheduleReconnect(delayMs: number) {
        if (!this.isEnabled() || this.reconnectTimer) return
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null
            void this.connect()
        }, delayMs)
    }
}

export const aiRealtimeClient = new AiRealtimeClient()
