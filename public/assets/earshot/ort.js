const ORT_URL = "freeshow-ai://bin/earshot-runtime/ort.webgpu.min.mjs";
const mod = await import(/* @vite-ignore */ ORT_URL);
export const InferenceSession = mod.InferenceSession;
export const Tensor = mod.Tensor;
export const env = mod.env;
export default mod.default;
