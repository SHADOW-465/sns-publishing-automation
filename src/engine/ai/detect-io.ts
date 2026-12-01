// What the two layout models take in and give out, checked against the real ONNX files (1 Dec 2026). Pure: used by the worker and by the node eval.
//   Egret-m (D-FINE): in `pixel_values` [1,3,640,640], RGB / 255, no mean/std (preprocessor_config: do_normalize false);
//                     out `logits` [1,Q,17] (sigmoid → score) and `pred_boxes` [1,Q,4] (cx,cy,w,h, 0-1 of the page).
//   PP-DocLayoutV3:   in `image` [1,3,800,800] (ImageNet mean/std), `im_shape` [1,2] = 800,800, `scale_factor` [1,2] = 800/h, 800/w;
//                     out `fetch_name_0` [N,7] = class, score, x1, y1, x2, y2, reading order (page pixels), `fetch_name_1` int32 [1] = N.
import type { DetBox } from './protocol.ts'

export type Tier = 'egret' | 'ppv3'

export const SIDE: Record<Tier, number> = { egret: 640, ppv3: 800 }

const MEAN = [0.485, 0.456, 0.406]
const STD = [0.229, 0.224, 0.225]

/** RGBA pixels of a side×side picture → CHW float32. */
export function tensorOf(rgba: ArrayLike<number>, side: number, tier: Tier): Float32Array {
  const n = side * side
  const f = new Float32Array(3 * n)
  for (let i = 0; i < n; i++)
    for (let k = 0; k < 3; k++) {
      const v = rgba[i * 4 + k] / 255
      f[k * n + i] = tier === 'ppv3' ? (v - MEAN[k]) / STD[k] : v
    }
  return f
}

/** The two extra inputs of PP-DocLayoutV3 for a picture that was w×h before it was stretched to 800×800. */
export const ppExtras = (w: number, h: number) => ({ imShape: [800, 800], scaleFactor: [800 / h, 800 / w] })

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x))

/** Egret: best class per query, boxes to page points. `w`,`h` = the page in points. */
export function decodeEgret(logits: ArrayLike<number>, boxes: ArrayLike<number>, q: number, w: number, h: number, nc = 17, cut = 0.3): DetBox[] {
  const out: DetBox[] = []
  for (let i = 0; i < q; i++) {
    let best = 0
    for (let c = 1; c < nc; c++) if (logits[i * nc + c] > logits[i * nc + best]) best = c
    const score = sigmoid(logits[i * nc + best])
    if (score < cut) continue
    const [cx, cy, bw, bh] = [boxes[i * 4], boxes[i * 4 + 1], boxes[i * 4 + 2], boxes[i * 4 + 3]]
    out.push({ cls: best, score, bbox: [(cx - bw / 2) * w, (cy - bh / 2) * h, (cx + bw / 2) * w, (cy + bh / 2) * h] })
  }
  return out
}

/** PP-DocLayoutV3: rows of 7 in picture pixels; `ptPerPx` takes them to page points. `count` is `fetch_name_1[0]` when there is one. */
export function decodePP(rows: ArrayLike<number>, ptPerPx: number, count?: number, cut = 0.3): DetBox[] {
  const n = Math.min(Math.floor(rows.length / 7), count ?? Infinity)
  const out: DetBox[] = []
  for (let i = 0; i < n; i++) {
    const r = i * 7
    if (rows[r + 1] < cut || rows[r] < 0) continue
    out.push({ cls: rows[r], score: rows[r + 1], bbox: [rows[r + 2] * ptPerPx, rows[r + 3] * ptPerPx, rows[r + 4] * ptPerPx, rows[r + 5] * ptPerPx], order: rows[r + 6] })
  }
  return out
}
