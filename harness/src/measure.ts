// 조각 6 레퍼런스 분석 카드 (2026-12-04 오너 결정): 레퍼런스 화면 이미지에서 잴 수 있는 값을 코드로 잰다.
// 색 코드와 면적 비율, 바탕색, 주 색(면인지 강조점인지), 채도 있는 색 수, 좌우 여백, 내용 띠 수.
// 세션은 이 값을 `4dd measure --image <파일>`로 보고 말로 적는 부분만 쓴다. 관문이 다시 재어 분석 카드의 `measured`에 써 넣는다.
// PNG와 JPEG를 잽니다 (JPEG는 jpeg-js 0.4.4, 2026-12-04 오너 승인 「JPEG만 허용」). WebP는 재지 않습니다. 화면 폭을 360dp로 맞춘 값입니다.

import { readFileSync, statSync } from "node:fs";
import { decodeImage, imageExt, MAX_IMAGE_BYTES, type Pixels } from "./designref.ts";

export const MEASURE_WIDTH_DP = 360;
/** 비슷한 색으로 묶는 색차 (CIE76) */
const MERGE_DE = 8;
/** 팔레트에 남기는 최소 면적 */
const MIN_RATIO = 0.004;
/** 채도 있는 색으로 보는 Lab 채도 */
const CHROMA = 20;
/** 넓은 색 밖에서도 팔레트에 남기는 강조색: 면적과 Lab 채도 */
const ACCENT_MIN_RATIO = 0.001;
const ACCENT_CHROMA = 40;
/** 주 색이 「면」인지 「강조점」인지 가르는 면적 */
const SURFACE_RATIO = 0.12;

export interface Measured {
  size: { width: number; height: number };
  /** 세로로 긴 휴대폰 화면인가 (세로/가로 1.5~2.6) */
  portrait: boolean;
  background: string;
  palette: { hex: string; ratio: number; chroma: number }[];
  primary: { hex: string; ratio: number; use: "면" | "강조점" } | null;
  /** 채도 있는 색 계열 수 (색상 25° 안은 한 계열) */
  chromatic: number;
  side_margin_dp: { left: number; right: number } | null;
  content: { rows: number; bands: number };
}

type Lab = [number, number, number];

const lin = (c: number) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
export function toLab(r: number, g: number, b: number): Lab {
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  const z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const [fx, fy, fz] = [f(x), f(y), f(z)];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
export const deltaE = (a: Lab, b: Lab) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const chromaOf = (l: Lab) => Math.hypot(l[1], l[2]);
const hueDeg = (l: Lab) => ((Math.atan2(l[2], l[1]) * 180) / Math.PI + 360) % 360;
const hex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
export function hexLab(h: string): Lab | null {
  const m = /^#([0-9a-f]{6})$/i.exec(h.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return toLab((n >> 16) & 255, (n >> 8) & 255, n & 255);
}

interface Cluster {
  n: number;
  r: number;
  g: number;
  b: number;
  lab: Lab;
}

/** PNG 바이트에서 잰 값. PNG가 아니면 오류 */
export function measurePng(data: Buffer): Measured {
  if (imageExt(data) !== "png") throw new Error("PNG가 아닙니다");
  return measurePixels(decodeImage(data));
}

/** PNG나 JPEG 바이트에서 잰 값 (형식은 바이트로 가림). 열지 못하면 까닭을 담은 오류 */
export function measureImage(data: Buffer): Measured {
  return measurePixels(decodeImage(data));
}

/** 해독한 화소(RGBA)에서 잰 값 */
export function measurePixels(img: Pixels): Measured {
  const { width, height } = img;
  const px = img.data;
  const step = Math.max(1, Math.floor(width / 240));
  const top = Math.floor(height * 0.05); // 상태 표시줄은 뺀다
  const bottom = Math.floor(height * 0.98);
  // 1) 색 통 (채널마다 5비트)
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  let total = 0;
  for (let y = top; y < bottom; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 4;
      if (px[i + 3] < 128) continue;
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      const o = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
      o.n++;
      o.r += r;
      o.g += g;
      o.b += b;
      buckets.set(key, o);
      total++;
    }
  }
  // 2) 비슷한 색끼리 묶음 (많은 통부터)
  const clusters: Cluster[] = [];
  for (const o of [...buckets.values()].sort((a, b) => b.n - a.n)) {
    const lab = toLab(o.r / o.n, o.g / o.n, o.b / o.n);
    let best: Cluster | null = null;
    let bestD = Infinity;
    for (const c of clusters) {
      const d = deltaE(c.lab, lab);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    // 묶음이 많아지면 작은 통은 가까운 묶음에 넣되, 멀리 떨어진 진한 색(작은 브랜드 강조색)은 따로 남긴다 (128개까지)
    const keepApart = chromaOf(lab) >= ACCENT_CHROMA && bestD >= 25 && clusters.length < 128;
    if (best && (bestD < MERGE_DE || (clusters.length >= 48 && o.n / total < MIN_RATIO && !keepApart))) {
      best.n += o.n;
      best.r += o.r;
      best.g += o.g;
      best.b += o.b;
      best.lab = toLab(best.r / best.n, best.g / best.n, best.b / best.n);
    } else clusters.push({ n: o.n, r: o.r, g: o.g, b: o.b, lab });
  }
  clusters.sort((a, b) => b.n - a.n);
  const color = (c: Cluster) => hex(c.r / c.n, c.g / c.n, c.b / c.n);
  const near = (lab: Lab) => clusters.reduce((best, c) => (deltaE(c.lab, lab) < deltaE(best.lab, lab) ? c : best), clusters[0]);
  // 3) 바탕: 화면 양쪽 가장자리에서 가장 많은 색
  const edge = new Map<Cluster, number>();
  for (let y = Math.floor(height * 0.1); y < Math.floor(height * 0.9); y += step) {
    for (const fx of [0.02, 0.03, 0.97, 0.98]) {
      const x = Math.floor(width * fx);
      const i = (y * width + x) * 4;
      const c = near(toLab(px[i], px[i + 1], px[i + 2]));
      edge.set(c, (edge.get(c) ?? 0) + 1);
    }
  }
  const bg = [...edge.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? clusters[0];
  // 넓은 색 여덟에, 면적은 작아도 채도가 높은 색(브랜드 강조색: 버튼, 아이콘) 넷을 더한다 (5차 실행에서 찾음: 사진이 많은 화면에서 주황 버튼이 빠짐)
  const wide = clusters.filter((c) => c.n / total >= MIN_RATIO).slice(0, 8);
  const accents = clusters.filter((c) => !wide.includes(c) && c.n / total >= ACCENT_MIN_RATIO && chromaOf(c.lab) >= ACCENT_CHROMA).slice(0, 4);
  const palette = [...wide, ...accents].map((c) => ({ hex: color(c), ratio: Math.round((c.n / total) * 1000) / 1000, chroma: Math.round(chromaOf(c.lab)) }));
  // 4) 주 색: 바탕이 아닌 채도 있는 색 가운데 가장 넓은 것
  const chromatic = clusters.filter((c) => c !== bg && c.n / total >= MIN_RATIO && chromaOf(c.lab) >= CHROMA);
  const main = chromatic.filter((c) => chromaOf(c.lab) >= 25).sort((a, b) => b.n - a.n)[0] ?? null;
  const hues: number[] = [];
  for (const c of chromatic) {
    const h = hueDeg(c.lab);
    if (!hues.some((x) => Math.min(Math.abs(x - h), 360 - Math.abs(x - h)) < 25)) hues.push(h);
  }
  // 5) 여백과 내용: 바탕과 다른 점이 있는 줄, 그 줄의 왼쪽·오른쪽 끝
  const bgLab = bg.lab;
  const lefts: number[] = [];
  const rights: number[] = [];
  const rows: boolean[] = [];
  const y0 = Math.floor(height * 0.08);
  const y1 = Math.floor(height * 0.95);
  for (let y = y0; y < y1; y += step) {
    let l = -1;
    let r = -1;
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 4;
      if (deltaE(toLab(px[i], px[i + 1], px[i + 2]), bgLab) > 12) {
        if (l < 0) l = x;
        r = x;
      }
    }
    rows.push(l >= 0);
    if (l >= 0 && l > width * 0.015 && r < width * 0.985) {
      lefts.push(l);
      rights.push(width - 1 - r);
    }
  }
  // 글자 줄은 오른쪽이 비어 있으므로, 상자(입력칸, 버튼, 카드)가 닿는 쪽을 보려고 아래 4분위를 쓴다
  const low = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 4)] : 0);
  const dp = (v: number) => Math.round((v / width) * MEASURE_WIDTH_DP);
  const gap = Math.max(1, Math.round((height * 0.02) / step));
  let bands = 0;
  let empty = gap;
  for (const on of rows) {
    if (on) {
      if (empty >= gap) bands++;
      empty = 0;
    } else empty++;
  }
  return {
    size: { width, height },
    portrait: height / width >= 1.5 && height / width <= 2.6,
    background: color(bg),
    palette,
    primary: main ? { hex: color(main), ratio: Math.round((main.n / total) * 1000) / 1000, use: main.n / total >= SURFACE_RATIO ? "면" : "강조점" } : null,
    chromatic: hues.length,
    side_margin_dp: lefts.length ? { left: dp(low(lefts)), right: dp(low(rights)) } : null,
    content: { rows: rows.length ? Math.round((rows.filter(Boolean).length / rows.length) * 100) / 100 : 0, bands },
  };
}

/** 레퍼런스 이미지 파일 하나를 잰다 (PNG, JPEG). 이미지가 아니거나 WebP거나, 너무 크거나, 해독하지 못하면 까닭을 담은 오류 */
export function measureFile(abs: string): Measured {
  const bytes = statSync(abs).size;
  if (bytes > MAX_IMAGE_BYTES) throw new Error(`${(bytes / 1e6).toFixed(1)}MB로 커서 열지 않습니다 (${MAX_IMAGE_BYTES / 1e6}MB까지)`);
  return measureImage(readFileSync(abs));
}

/** 색 하나가 잰 팔레트의 어느 색과 가장 가까운가 (색차와 색상 차이) */
export function nearestMeasured(hexColor: string, m: Measured): { hex: string; deltaE: number; hueDiff: number } | null {
  const lab = hexLab(hexColor);
  if (!lab) return null;
  const cands = [...m.palette.map((p) => p.hex), m.background, ...(m.primary ? [m.primary.hex] : [])];
  let best: { hex: string; deltaE: number; hueDiff: number } | null = null;
  for (const h of cands) {
    const l = hexLab(h)!;
    const d = deltaE(lab, l);
    const hd = Math.abs(hueDeg(lab) - hueDeg(l));
    if (!best || d < best.deltaE) best = { hex: h, deltaE: Math.round(d * 10) / 10, hueDiff: Math.round(Math.min(hd, 360 - hd)) };
  }
  return best;
}

export function measureReport(m: Measured): string {
  return JSON.stringify(m, null, 2);
}
