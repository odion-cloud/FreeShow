import { app } from "electron"
import fs from "fs"
import path from "path"
import type { AiSetupOptions, EngineStatus } from "../../../types/ai/Ai"
import { createFolder, getFolderSize } from "../../utils/files"
import { STT_MODEL_REGISTRY } from "./models/sttModelRegistry"
import { stopAllLocalBrains } from "../llm/providers/localLlama"

export async function aiHandleLocalSetup(data: AiSetupOptions): Promise<boolean> {
    const { action, engineId, modelId, customPath } = data

    if (action === "stop_brain") {
        stopAllLocalBrains()
        return true
    }
    if (action === "verify") return LocalModelManager.verifyCustomPath(engineId, customPath || "")

    const downloadActions = {
        download: () => (modelId ? LocalModelManager.downloadModel(engineId, modelId) : LocalModelManager.downloadEngine(engineId, customPath)),
        cancel: () => (modelId ? LocalModelManager.cancelModelDownload(engineId, modelId) : LocalModelManager.cancelEngineDownload(engineId)),
        delete: () => (modelId ? LocalModelManager.deleteModel(engineId, modelId) : LocalModelManager.deleteEngine(engineId))
    }

    return downloadActions[action]?.() ?? false
}

const BIN_DIR = path.join(app.getPath("userData"), "bin")

export class LocalModelManager {
    private static getManager(_engineId: string): any {
        return null
    }

    private static isSttPackage(id: string): boolean {
        return Boolean(STT_MODEL_REGISTRY[id])
    }

    private static removePath(targetPath: string, isDir = false): boolean {
        try {
            fs.rmSync(targetPath, { recursive: isDir, force: true })
            return true
        } catch (err) {
            console.error(`Could not remove ${targetPath}:`, err)
            return false
        }
    }

    static getEngineDir = (engineId: string) => path.join(BIN_DIR, engineId)
    static getModelDir = (engineId: string) => path.join(BIN_DIR, engineId, "models")
    static getSttPackageDir = (packageId: string) => {
        const def = STT_MODEL_REGISTRY[packageId]
        if (def?.binSubdir) return path.join(BIN_DIR, def.binSubdir)
        if (packageId === "yamnet-scene") return path.join(BIN_DIR, "scene-classifier")
        if (packageId === "wespeaker-voice-lock") return path.join(BIN_DIR, "voice-lock")
        return path.join(BIN_DIR, "stt-models", packageId)
    }
    static getModelPath = (engineId: string, modelId: string) => path.join(this.getModelDir(engineId), `ggml-${modelId}.bin`)

    static getEnginePath(engineId: string) {
        const manager = this.getManager(engineId)
        return manager ? path.join(this.getEngineDir(engineId), manager.getBinaryName()) : null
    }

    static async getStatus(engineId: string, modelId?: string, customPath?: string): Promise<EngineStatus> {
        if (this.isSttPackage(engineId)) {
            const { SttModelSetupManager } = require("./models/sttModels")
            if (!SttModelSetupManager.isPlatformSupported(engineId)) {
                return { ready: false, unsupported: true, error: `${engineId} is not supported on this platform` }
            }
            const pkgDir = this.getSttPackageDir(engineId)
            const tsttDir = this.getEngineDir("tstt")
            const integrity = await SttModelSetupManager.checkModelReady(engineId, pkgDir, tsttDir)
            if (integrity === "ok") return { ready: true, localPath: pkgDir }
            return { ready: false, error: `The local model is ${integrity}` }
        }

        const manager = this.getManager(engineId)
        if (!manager) return { ready: false }

        if (modelId) {
            const modelPath = customPath || this.getModelPath(engineId, modelId)
            return { ready: await manager.verifyModel?.(modelPath), localPath: modelPath }
        }

        const enginePath = customPath || this.getEnginePath(engineId)
        return { ready: Boolean(enginePath && (await manager.verifyEngine(enginePath))), localPath: enginePath }
    }

    static async verifyCustomPath(engineId: string, customPath: string) {
        const manager = this.getManager(engineId)
        return Boolean(manager && customPath && (await manager.verifyEngine(customPath)))
    }

    static async downloadEngine(engineId: string, modeHint?: string) {
        if (this.isSttPackage(engineId)) {
            const { SttModelSetupManager } = require("./models/sttModels")
            if (!SttModelSetupManager.isPlatformSupported(engineId)) return false
            const result = await SttModelSetupManager.downloadModelPackage(
                engineId,
                this.getSttPackageDir(engineId),
                this.getEngineDir("tstt"),
                modeHint
            )
            return result?.ok === true
        }

        const manager = this.getManager(engineId)
        if (!manager) return false
        if (manager.isPlatformSupported && !manager.isPlatformSupported()) return false

        const outputFolder = this.getEngineDir(engineId)
        createFolder(outputFolder)

        const result = await manager.downloadEngine(outputFolder)
        return result?.ok === true
    }

    static cancelEngineDownload(engineId: string) {
        if (this.isSttPackage(engineId)) {
            const { SttModelSetupManager } = require("./models/sttModels")
            SttModelSetupManager.cancelDownload(engineId)
            return true
        }
        this.getManager(engineId)?.cancelEngineDownload()
        return true
    }

    static async downloadModel(engineId: string, modelId: string) {
        const manager = this.getManager(engineId)
        if (!manager) return false

        createFolder(this.getModelDir(engineId))
        const outputPath = this.getModelPath(engineId, modelId)

        const result = await manager.downloadModel(modelId, outputPath)
        return result?.ok === true && (await manager.verifyModel(outputPath))
    }

    static cancelModelDownload(engineId: string, modelId: string) {
        this.getManager(engineId)?.cancelModelDownload(modelId)
        return true
    }

    static deleteModel = (engineId: string, modelId: string) => this.removePath(this.getModelPath(engineId, modelId))
    static deleteEngine = (engineId: string) =>
        this.removePath(this.isSttPackage(engineId) ? this.getSttPackageDir(engineId) : this.getEngineDir(engineId), true)

    private static ENGINES = ["nemotron", "sherpa-onnx", "tstt", "stt-models", "brain-runtime"]
    static async getDownloadedBinFiles() {
        const files = this.ENGINES.map((engineFolder) => {
            const filePath = path.join(BIN_DIR, engineFolder)
            const size = getFolderSize(filePath)
            return size > 0 ? { path: filePath, name: engineFolder, size } : null
        })
        return files.filter(Boolean) as { path: string; name: string; size: number }[]
    }

    static deleteBinFile = (data: { path: string }) => this.removePath(data.path)
}
