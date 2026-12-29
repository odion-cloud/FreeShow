declare module "lalia" {
    export type OrbState = "idle" | "connecting" | "listening" | "thinking" | "speaking" | "muted"
    export type Appearance = "auto" | "light" | "dark"
    export interface AudioFrame {
        level: number
        low: number
        mid: number
        high: number
    }
    export type AudioSampler = (() => AudioFrame | number) & { dispose?: () => void }
    export interface Variant {
        name: string
    }
    export interface OrbOptions {
        variant: Variant
        state?: OrbState
        scheme?: unknown
        colors?: readonly string[]
        input?: AudioSampler | null
        output?: AudioSampler | null
        motion?: Record<string, unknown>
        transition?: Record<string, unknown>
        appearance?: Appearance
        maxPixelRatio?: number
    }
    export class OrbEngine {
        readonly canvas: HTMLCanvasElement
        constructor(canvas: HTMLCanvasElement, options: OrbOptions)
        setState(state: OrbState): void
        setVariant(variant: Variant): void
        setAppearance(appearance: Appearance): void
        setInput(input: AudioSampler | null): void
        setOutput(output: AudioSampler | null): void
        destroy(): void
    }
}

declare module "lalia/variants" {
    import type { Variant } from "lalia"
    export const prism: Variant
    export const glass: Variant
    export const wisp: Variant
    export const lumen: Variant
    export const chrome: Variant
    export const silk: Variant
    export const satin: Variant
    export const cloud: Variant
    export const haze: Variant
}
