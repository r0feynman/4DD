// 조각 6 글꼴 (2026-12-04 오너 결정): 하네스 글꼴 목록(design/fonts.json)의 글꼴을 앱에 넣는다.
// Google Fonts가 내주는 굵기별 고정 파일을 받아 목록의 sha256과 견주고, 맞으면 mobile/assets/fonts/에 둔다(라이선스 OFL.txt와 함께).
// Figma는 같은 Google Fonts의 글꼴을 쓰므로, Figma와 앱과 화면 비교(N26F)가 같은 글꼴로 그린다.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FONTS_FILE } from "./drafts.ts";

export const FONT_DIR = "mobile/assets/fonts";

export interface AppFontFile {
  weight: number;
  file: string;
  font_name: string;
  url: string;
  sha256: string;
  bytes: number;
}

export interface FontCatalog {
  source: { raw: string };
  fonts: { id: string; family: string; kind: string; license: string; license_file: string; app: AppFontFile[] }[];
}

export class FontError extends Error {}

export function fontCatalog(): FontCatalog {
  return JSON.parse(readFileSync(FONTS_FILE, "utf8")) as FontCatalog;
}

/** 내려받기 (curl, 시간 상한). 테스트는 바꿔 끼운다 */
export type Getter = (url: string) => Buffer;
export const curlGet: Getter = (url) => {
  const dir = mkdtempSync(join(tmpdir(), "4dd-font-"));
  try {
    const out = join(dir, "f");
    const r = spawnSync("curl", ["-sSfL", "--max-time", "180", "-o", out, url], { encoding: "utf8", timeout: 200_000 });
    if (r.status !== 0) throw new FontError(`내려받지 못했습니다 (${url}): ${(r.stderr || "").trim().slice(0, 200)}`);
    return readFileSync(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/**
 * 글꼴 하나의 굵기별 파일을 받아 sha256을 확인하고 앱 폴더에 둔다. 이미 같은 파일이 있으면 받지 않는다.
 * 해시가 다르면 쓰지 않고 오류 (Google Fonts가 파일을 바꿨으면 목록을 새로 고정해야 함)
 */
export function fetchFont(root: string, id: string, outDir = FONT_DIR, get: Getter = curlGet, catalog: FontCatalog = fontCatalog()): { family: string; files: { file: string; font_name: string; weight: number; fetched: boolean }[]; license: string } {
  const cat = catalog;
  const font = cat.fonts.find((f) => f.id === id);
  if (!font) throw new FontError(`하네스 글꼴 목록에 없는 글꼴입니다: ${id} (${cat.fonts.map((f) => f.id).join(", ")})`);
  const dir = join(root, outDir);
  mkdirSync(dir, { recursive: true });
  const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  const files = font.app.map((a) => {
    const target = join(dir, a.file);
    if (existsSync(target) && sha(readFileSync(target)) === a.sha256) return { file: `${outDir}/${a.file}`, font_name: a.font_name, weight: a.weight, fetched: false };
    const data = get(a.url);
    const got = sha(data);
    if (got !== a.sha256) throw new FontError(`${a.file}의 해시가 목록과 다릅니다 (받은 ${got.slice(0, 12)}, 목록 ${a.sha256.slice(0, 12)}). 쓰지 않았습니다`);
    writeFileSync(target, data);
    return { file: `${outDir}/${a.file}`, font_name: a.font_name, weight: a.weight, fetched: true };
  });
  const licenseRel = `${outDir}/OFL-${font.family.replace(/ /g, "")}.txt`;
  if (!existsSync(join(root, licenseRel))) writeFileSync(join(root, licenseRel), get(`${cat.source.raw}${font.license_file}`));
  return { family: font.family, files, license: licenseRel };
}

export function fontReport(r: ReturnType<typeof fetchFont>): string {
  return [
    `${r.family}: ${r.files.length}개 파일 (sha256 확인함)`,
    ...r.files.map((f) => `- ${f.file} · 굵기 ${f.weight} · expo-font 이름 "${f.font_name}"${f.fetched ? "" : " (이미 있음)"}`),
    `- 라이선스: ${r.license}`,
    `앱에서는 useFonts({ ${r.files.map((f) => `"${f.font_name}": require("./${f.file.replace(/^mobile\//, "")}")`).join(", ")} })(mobile/ 기준 경로)처럼 굵기마다 이름으로 불러, 글자 부품이 굵기에 맞는 이름을 고릅니다 (fontWeight 대신). Figma에서는 글꼴 이름 "${r.family}"를 씁니다.`,
  ].join("\n");
}
