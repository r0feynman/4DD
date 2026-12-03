// 승격된 주의점 (조각 5, 명세 「승격된 줄이 들어가는 곳」)
//
// 4dd context가 그 노드의 지시문 뒤 「승격된 주의점」 칸에 넣는 줄이다. 지시문 파일은 고치지 않고, 원장 node_end의 loaded에
// 학습 ID가 남아 줄마다 효과를 셀 수 있다.
//
// 3단계: 시험 세트가 같은 하네스 커밋에 시험 중인 줄 하나만 더한 후보와 지금 규칙을 견줄 수 있게, 다시 돌리는 실행에
//        넣을 주의점 목록을 파일로 넘긴다(환경 변수 FOURDD_NOTES). 이 목록이 있으면 그것만 넣는다.
// 4단계: 목록이 없으면 프로젝트의 승격된 주의점(.4dd/learnings.yaml)을 넣는다.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parse, stringify } from "yaml";

export interface Note {
  /** 학습 ID (L5) */
  id: string;
  /** 주의점을 넣을 노드 */
  node: string;
  /** 그대로 넣을 한 줄 */
  line: string;
  /** project: 프로젝트 층 · common: 공통 층 (5단계) */
  layer?: "project" | "common";
}

/** 다시 돌리는 실행에 넣을 주의점 목록 파일 (4dd replay가 정함) */
export const NOTES_ENV = "FOURDD_NOTES";

/** 주의점 목록의 해시 (같은 규칙으로 돌렸는지 견줄 때). 비었으면 undefined (주의점 없이 돈 옛 기록과 같음) */
export function notesHash(notes: readonly Note[] | undefined): string | undefined {
  if (!notes?.length) return undefined;
  const key = [...notes].sort((a, b) => a.id.localeCompare(b.id) || a.node.localeCompare(b.node)).map((n) => `${n.id}|${n.node}|${n.line}`).join("\n");
  return createHash("sha256").update(key).digest("hex").slice(0, 12);
}

export function writeNotesFile(file: string, notes: readonly Note[]): void {
  writeFileSync(file, stringify(notes.map((n) => ({ id: n.id, node: n.node, line: n.line, ...(n.layer ? { layer: n.layer } : {}) }))), "utf8");
}

/** 환경 변수로 넘겨받은 주의점 목록. 없으면 null */
export function overlayNotes(env: NodeJS.ProcessEnv = process.env): Note[] | null {
  const file = env[NOTES_ENV];
  if (!file) return null;
  if (!existsSync(file)) return [];
  const list = parse(readFileSync(file, "utf8")) as unknown;
  return Array.isArray(list) ? (list as Note[]).filter((n) => n && typeof n.id === "string" && typeof n.node === "string" && typeof n.line === "string") : [];
}

/** 이 노드에 넣을 주의점 */
export function notesFor(nodeId: string, env: NodeJS.ProcessEnv = process.env): Note[] {
  const overlay = overlayNotes(env);
  return (overlay ?? []).filter((n) => n.node === nodeId);
}

/** 맥락의 「승격된 주의점」 칸 */
export function notesSection(notes: readonly Note[]): string {
  return ["## 승격된 주의점", "지난 스프린트들에서 이 노드에 대해 배운 것입니다. 지시문과 함께 지킵니다.", ...notes.map((n) => `- ${n.line}`)].join("\n");
}
