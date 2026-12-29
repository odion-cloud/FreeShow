const importRuntime = new Function("u", "return import(u)") as (url: string) => Promise<any>
const VOICE_LOCK_STORAGE_KEY = "freeshow.ai.pastorVoicePrint.v1"

export interface StoredVoicePrint {
    vector: number[]
    enrolledAt: number
    sampleSeconds: number
}

export class PastorVoiceLock {
    private static model: any = null
    private static loading: Promise<any> | null = null
    private static pastorEmbedding: Float32Array | null = null
    private static ring = new Float32Array(24000) // 1.5s @ 16 kHz
    private static ringPos = 0
    private static ringFilled = false
    private static lastSimilarity = 1.0

    static hasEnrollment(): boolean {
        return Boolean(this.loadEnrollment())
    }

    static loadEnrollment(): StoredVoicePrint | null {
        if (this.pastorEmbedding) {
            return {
                vector: Array.from(this.pastorEmbedding),
                enrolledAt: 0,
                sampleSeconds: 10
            }
        }
        try {
            const raw = localStorage.getItem(VOICE_LOCK_STORAGE_KEY)
            if (!raw) return null
            const parsed = JSON.parse(raw) as StoredVoicePrint
            if (!Array.isArray(parsed?.vector) || parsed.vector.length < 64) return null
            this.pastorEmbedding = Float32Array.from(parsed.vector)
            return parsed
        } catch {
            return null
        }
    }

    static clearEnrollment() {
        this.pastorEmbedding = null
        this.lastSimilarity = 1.0
        try {
            localStorage.removeItem(VOICE_LOCK_STORAGE_KEY)
        } catch {}
    }

    static async ensureLoaded(): Promise<boolean> {
        if (this.model) return true
        if (this.loading) return Boolean(await this.loading)

        this.loading = (async () => {
            try {
                const baseUrl = new URL("./assets/earshot/", window.location.href).href
                const speakerMod = await importRuntime(`${baseUrl}speaker.js`)
                this.model = await speakerMod.VoiceModel.load("freeshow-ai://bin/voice-lock/voxceleb_resnet34_LM.onnx", {
                    device: "wasm"
                })
                return this.model
            } catch (err) {
                console.warn("[VoiceLock] Could not load WeSpeaker model:", (err as Error)?.message || err)
                return null
            }
        })()

        const loaded = await this.loading
        if (!loaded) this.loading = null
        return Boolean(loaded)
    }

    static async enrollFromSamples(audio16kHz: Float32Array): Promise<{ ok: boolean; error?: string }> {
        const ready = await this.ensureLoaded()
        if (!ready || !this.model) {
            return { ok: false, error: "WeSpeaker Pastor Voice Lock model (27 MB) is not downloaded in Models tab." }
        }
        if (audio16kHz.length < 16000) {
            return { ok: false, error: "Need at least 1 second of pastor voice audio." }
        }

        const embedding: Float32Array = await this.model.embed(audio16kHz)
        this.pastorEmbedding = embedding
        const record: StoredVoicePrint = {
            vector: Array.from(embedding),
            enrolledAt: Date.now(),
            sampleSeconds: Math.round((audio16kHz.length / 16000) * 10) / 10
        }
        try {
            localStorage.setItem(VOICE_LOCK_STORAGE_KEY, JSON.stringify(record))
        } catch {}
        return { ok: true }
    }

    static pushAudio(samples16kHz: Float32Array) {
        for (let i = 0; i < samples16kHz.length; i++) {
            this.ring[this.ringPos++] = samples16kHz[i]
            if (this.ringPos >= this.ring.length) {
                this.ringPos = 0
                this.ringFilled = true
            }
        }
    }

    static getLastSimilarity(): number {
        return this.lastSimilarity
    }

    static async checkCurrentWindow(threshold = 0.42): Promise<{ matched: boolean; similarity: number }> {
        const pastor = this.pastorEmbedding || (this.loadEnrollment() ? this.pastorEmbedding : null)
        if (!pastor || !this.model || !this.ringFilled) {
            return { matched: true, similarity: 1.0 }
        }

        const ordered = new Float32Array(this.ring.length)
        const tailLen = this.ring.length - this.ringPos
        ordered.set(this.ring.subarray(this.ringPos), 0)
        ordered.set(this.ring.subarray(0, this.ringPos), tailLen)

        try {
            const candidate: Float32Array = await this.model.embed(ordered)
            let dot = 0
            const len = Math.min(candidate.length, pastor.length)
            for (let i = 0; i < len; i++) dot += candidate[i] * pastor[i]
            this.lastSimilarity = dot
            return { matched: dot >= threshold, similarity: dot }
        } catch {
            return { matched: true, similarity: 1.0 }
        }
    }
}

