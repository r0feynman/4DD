// 하네스 버전 관리 (조각 5 1단계, 명세 「하네스 버전」)
//
// harness/ 아래 하네스 파일(노드 정의와 지시문 nodes/, 코드 src/, 스킬 skills/, 공통 층 learnings.yaml, 디자인 원칙과 리뷰 루브릭 design/)이 바뀌면
// nodes.yaml의 version을 올려야 한다. 원장의 모든 이벤트가 그 버전(harness)을 남기므로, 버전이 올라야
// 설계 ③의 「규칙을 올린 하네스 버전 전후」를 원장으로 셀 수 있다 (버전을 0.2.0으로 정한 뒤 하네스 파일이 55번 바뀌는 동안 그대로였음).
//
// 올리는 법: 끝자리 = 지시문이나 주의점(공통 층)만 바뀜 · 가운데 자리 = 관문·노드·검사·코드·원장 이벤트를 더함
//            · 앞자리 = 원장 형식이 바뀜(ledger.ts의 SCHEMA_VERSION, 이미 있는 이벤트를 다르게 읽어야 함)
// 막는 곳: git pre-commit(커밋할 변경, --staged)과 CI(가지의 커밋마다, --range). 둘 다 4dd check version.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 이 하네스 폴더 (src/의 한 단계 위) */
const HARNESS_DIR = fileURLToPath(new URL("..", import.meta.url));
/** 버전을 올려야 하는 하네스 파일 (하네스 폴더 기준). 시험(test/), 픽스처(fixtures/), README, 잠금 파일은 아니다 */
export const VERSIONED_PATHS = ["nodes/", "src/", "skills/", "learnings.yaml", "design/"];
export const NODES_FILE = "nodes/nodes.yaml";

export interface VersionCheck {
  ok: boolean;
  /** 사람이 읽을 한 줄 */
  detail: string;
  /** 버전을 올려야 하는데 올리지 않은 커밋 (--range) */
  bad?: string[];
}

export class VersionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VersionError";
  }
}

/** nodes.yaml 글에서 하네스 버전 */
export function parseVersion(text: string | null): string | null {
  if (text === null) return null;
  return /^version:\s*["']?(\d+\.\d+\.\d+)["']?\s*(?:#.*)?$/m.exec(text)?.[1] ?? null;
}

/** 두 버전 비교: 음수면 a가 낮음 */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

/** 저장소 기준 경로 목록에서 하네스 파일만 (sub: 저장소 안의 하네스 폴더, 예: harness) */
export function versionedFiles(files: string[], sub: string): string[] {
  const prefix = sub === "." || sub === "" ? "" : `${sub.replace(/\/$/, "")}/`;
  return files.filter((f) => f.startsWith(prefix) && VERSIONED_PATHS.some((p) => (p.endsWith("/") ? f.slice(prefix.length).startsWith(p) : f.slice(prefix.length) === p)));
}

/**
 * 변경 하나의 판정: 하네스 파일이 바뀌었으면 버전이 올라야 한다 (전보다 커야 함).
 * before가 null이면(하네스가 처음 생김) after에 버전만 있으면 된다
 */
export function judgeChange(changed: string[], before: string | null, after: string | null, sub: string, label: string): VersionCheck {
  const touched = versionedFiles(changed, sub);
  if (!touched.length) return { ok: true, detail: `${label}: 하네스 파일이 바뀌지 않았습니다` };
  if (!after) return { ok: false, detail: `${label}: ${sub}/${NODES_FILE}에서 버전(version)을 읽지 못했습니다` };
  if (before && compareVersions(after, before) <= 0) {
    const shown = touched.slice(0, 4).join(", ") + (touched.length > 4 ? ` 외 ${touched.length - 4}개` : "");
    return {
      ok: false,
      detail: `${label}: 하네스 파일(${shown})이 바뀌었는데 ${sub}/${NODES_FILE}의 version이 ${before}${after === before ? " 그대로" : `에서 ${after}로 내려감`}입니다. 올리는 법: 지시문·주의점만 바뀌면 끝자리, 관문·노드·검사·코드·원장 이벤트를 더하면 가운데 자리, 원장 형식(schema_version)이 바뀌면 앞자리`,
    };
  }
  return { ok: true, detail: `${label}: 하네스 파일 ${touched.length}개가 바뀌었고 버전을 ${before ?? "(없음)"} → ${after}로 올렸습니다` };
}

/**
 * git이 훅을 부를 때 넘기는 GIT_DIR 등을 뺀다 (2026-12-05 찾음: 다른 작업 폴더(worktree)의 pre-commit에서 GIT_DIR이 있으면
 * `git -C <하네스 폴더> rev-parse --show-toplevel`이 하네스 폴더를 최상위로 알려, 바뀐 하네스 파일을 못 보고 통과시킴).
 * 커밋할 내용을 담은 GIT_INDEX_FILE은 그대로 두되 절대 경로로 바꾼다
 */
function gitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_PREFIX", "GIT_COMMON_DIR"]) delete env[k];
  if (env.GIT_INDEX_FILE && !isAbsolute(env.GIT_INDEX_FILE)) env.GIT_INDEX_FILE = resolve(process.cwd(), env.GIT_INDEX_FILE);
  return env;
}
const run = (top: string, args: string[]): string => execFileSync("git", ["-C", top, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024, env: gitEnv() });
const tryShow = (top: string, spec: string): string | null => {
  try {
    return run(top, ["show", spec]);
  } catch {
    return null;
  }
};

/** 이 하네스가 든 git 저장소와 그 안의 하네스 폴더 */
export function harnessRepo(dir: string = HARNESS_DIR): { top: string; sub: string } {
  let top: string;
  try {
    top = run(dir, ["rev-parse", "--show-toplevel"]).trim();
  } catch {
    throw new VersionError(`하네스가 git 저장소 안에 있지 않습니다: ${dir}`);
  }
  return { top, sub: relative(top, dir).split("\\").join("/") || "." };
}

const nodesSpec = (sub: string) => (sub === "." ? NODES_FILE : `${sub}/${NODES_FILE}`);

/** pre-commit: 커밋할 변경(인덱스)과 마지막 커밋을 견준다 */
export function checkStaged(repo: { top: string; sub: string } = harnessRepo()): VersionCheck {
  const changed = run(repo.top, ["diff", "--cached", "--name-only"]).split("\n").filter(Boolean);
  const before = parseVersion(tryShow(repo.top, `HEAD:${nodesSpec(repo.sub)}`));
  const after = parseVersion(tryShow(repo.top, `:${nodesSpec(repo.sub)}`));
  return judgeChange(changed, before, after, repo.sub, "커밋할 변경");
}

/**
 * CI: base..head의 커밋마다 (첫 부모 기준). 하네스 파일을 바꾼 커밋은 모두 버전을 올렸어야 한다.
 * base가 비었거나 0으로만 된 커밋(새 가지의 첫 푸시)이면 head 하나만 본다
 */
export function checkRange(base: string, head: string, repo: { top: string; sub: string } = harnessRepo()): VersionCheck {
  const zero = !base || /^0+$/.test(base);
  let commits: string[];
  try {
    commits = zero ? [run(repo.top, ["rev-parse", head]).trim()] : run(repo.top, ["rev-list", "--reverse", "--first-parent", `${base}..${head}`]).split("\n").filter(Boolean);
  } catch (e) {
    throw new VersionError(`커밋 범위 ${base}..${head}를 읽지 못했습니다: ${String((e as { stderr?: string }).stderr ?? (e as Error).message).trim().split("\n")[0]}`);
  }
  const bad: string[] = [];
  const lines: string[] = [];
  for (const c of commits) {
    let parent: string | null = null;
    try {
      parent = run(repo.top, ["rev-parse", "--verify", "--quiet", `${c}^1`]).trim() || null;
    } catch {
      parent = null;
    }
    const changed = parent ? run(repo.top, ["diff", "--name-only", parent, c]).split("\n").filter(Boolean) : run(repo.top, ["show", "--name-only", "--format=", c]).split("\n").filter(Boolean);
    const before = parent ? parseVersion(tryShow(repo.top, `${parent}:${nodesSpec(repo.sub)}`)) : null;
    const after = parseVersion(tryShow(repo.top, `${c}:${nodesSpec(repo.sub)}`));
    const r = judgeChange(changed, before, after, repo.sub, c.slice(0, 8));
    if (!r.ok) {
      bad.push(c);
      lines.push(r.detail);
    }
  }
  if (bad.length) return { ok: false, detail: `버전을 올리지 않은 하네스 커밋 ${bad.length}개:\n- ${lines.join("\n- ")}`, bad };
  return { ok: true, detail: `커밋 ${commits.length}개: 하네스 파일을 바꾼 커밋은 모두 버전을 올렸습니다` };
}

/**
 * 공통 층을 바꿀 때 (조각 5 5단계): 하네스 저장소의 nodes.yaml 버전이 마지막 커밋과 같으면 끝자리를 올린다
 * (공통 층의 주의점만 바뀜). 이미 올렸으면 그대로 둔다. 커밋은 하지 않는다 (개발자가 하네스 저장소에 커밋).
 * 돌려주는 값: 올린 새 버전, 올리지 않았으면 null
 */
export function bumpForCommonLayer(dir: string = HARNESS_DIR): string | null {
  const repo = harnessRepo(dir);
  const file = join(dir, NODES_FILE);
  const text = readFileSync(file, "utf8");
  const now = parseVersion(text);
  const head = parseVersion(tryShow(repo.top, `HEAD:${nodesSpec(repo.sub)}`));
  if (!now || (head && compareVersions(now, head) > 0)) return null;
  const [a, b, c] = now.split(".").map(Number);
  const next = `${a}.${b}.${c + 1}`;
  writeFileSync(file, text.replace(/^version:\s*["']?\d+\.\d+\.\d+["']?/m, `version: ${next}`), "utf8");
  return next;
}
