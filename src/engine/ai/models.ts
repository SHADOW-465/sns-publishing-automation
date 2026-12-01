// Pinned runtimes and model files (MODELS.md, HF API 1 Dec 2026). Commit SHAs, never "main".
// Hosts: cdn.jsdelivr.net and huggingface.co only. Nothing here is copied into dist/.

export interface PinnedFile {
  /** short id used in progress messages */
  id: string
  url: string
  sha256: string
  bytes: number
}

const ort = (file: string) => `https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/${file}`
const hf = (repo: string, rev: string, file: string) => `https://huggingface.co/${repo}/resolve/${rev}/${file}`

const PP = 'alex-dinh/PP-DocLayoutV3-ONNX'
const PP_REV = '7952bce3e684c7aa90aa7bf47798e8efae3c0921'
const EG = 'ningpp/docling-layout-egret-medium-ONNX'
const EG_REV = '06b27d85c5a004eb024ca82f78e094fb7bf47e47'
const QW = 'onnx-community/Qwen3.5-0.8B-ONNX'
const QW_REV = '8fe9dbe3fb39fe902e18df9be84b6a0ac77ae0f6'
const GG = 'unsloth/Qwen3.5-0.8B-GGUF'
const GG_REV = '6ab461498e2023f6e3c1baea90a8f0fe38ab64d0'

/** onnxruntime-web 1.31.1. The worker imports the bundle from a blob URL after the hash check. */
export const RUNTIME: readonly PinnedFile[] = [
  { id: 'ort', url: ort('ort.webgpu.bundle.min.mjs'), sha256: 'c90275ffcd0e74e8929f527840ce9339399bfd45f11a74887e4b81a893907b70', bytes: 122491 },
  { id: 'ort-wasm', url: ort('ort-wasm-simd-threaded.wasm'), sha256: '4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d', bytes: 14848852 },
  { id: 'ort-jsep', url: ort('ort-wasm-simd-threaded.jsep.wasm'), sha256: '5ab8361783822d02a57d1e97cf2514bceb451a628f2b29ae0d7b6e618201ff8f', bytes: 29520971 },
]

/** Where ORT loads the wasm from when we do not hand it the bytes. Same pin as RUNTIME. */
export const ORT_WASM_PATH = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/'

export const PPV3: PinnedFile = {
  id: 'ppv3',
  url: hf(PP, PP_REV, 'PP-DocLayoutV3.onnx'),
  sha256: 'd24809294b2f9f1a9a2767043a64df2714b66e5be056887be2233d1117d784f6',
  bytes: 130502049,
}

export const EGRET: PinnedFile = {
  id: 'egret',
  url: hf(EG, EG_REV, 'model.onnx'),
  sha256: 'e64ebaa061f6f8b4c049fa109590876532a67b77a4f6c00508a7def24844757b',
  bytes: 78481216,
}

const qwen = (id: string, file: string, sha256: string, bytes: number): PinnedFile => ({ id, url: hf(QW, QW_REV, file), sha256, bytes })

/** Qwen3.5-0.8B q4f16 (shader-f16) and the q4 fallback, plus the CPU GGUF. Not loaded in this step. */
export const VLM_Q4F16: readonly PinnedFile[] = [
  qwen('qwen-dec-q4f16', 'onnx/decoder_model_merged_q4f16.onnx_data', '468cf83a51e81e27ffb4210268b1b09979e68dd128ad5fe347e5d08721cecc41', 436662272),
  qwen('qwen-emb-q4f16', 'onnx/embed_tokens_q4f16.onnx_data', 'ec4a1f13ff942653b52000a7a0ec40504110d8be9a0ecab2da4d3063588ed563', 147005440),
  qwen('qwen-vis-q4f16', 'onnx/vision_encoder_q4f16.onnx_data', '0847376fcef41cb3874a21f0eb1b75428502537e16f360bdbf854e71ef552319', 61919744),
  qwen('qwen-tok', 'tokenizer.json', '89da80cc6689bef4d90cc1028249436975ffb0814618f1d93c65310e05801a9b', 19226111),
]

export const VLM_Q4: readonly PinnedFile[] = [
  qwen('qwen-dec-q4', 'onnx/decoder_model_merged_q4.onnx_data', 'fb38200610a2206aa4c10f4c5f41c08107e2b0b44968166943b3937a1eb11f84', 485425152),
  qwen('qwen-emb-q4', 'onnx/embed_tokens_q4.onnx_data', '9210b1d26eb14136d3522584d17da14cc5f4b82b6f5607e6d80d59424a8cbe99', 162897920),
  qwen('qwen-vis-q4', 'onnx/vision_encoder_q4.onnx_data', '98aebedf02fc5414fd1c7f06a6580b42e272600ace9ecd33bfbc479a0c541c64', 68267008),
]

export const VLM_CPU: readonly PinnedFile[] = [
  { id: 'qwen-gguf', url: hf(GG, GG_REV, 'Qwen3.5-0.8B-Q4_K_M.gguf'), sha256: 'bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517', bytes: 532517120 },
  { id: 'qwen-mmproj', url: hf(GG, GG_REV, 'mmproj-F16.gguf'), sha256: '56e4c6cfe73b0c82e3e82bc518d7591997e61d81f723fc41a586f4fa69ea2453', bytes: 204987232 },
]

/** Detector file for a tier. `vlm` is pinned but not started here. */
export function detectorFile(tier: 'egret' | 'ppv3'): PinnedFile {
  return tier === 'ppv3' ? PPV3 : EGRET
}

/** Free bytes a download needs: file size × 1.2, plus 200 MB. */
export const needBytes = (bytes: number) => Math.ceil(bytes * 1.2 + 200 * 1e6)
