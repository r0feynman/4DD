// 승격된 주의점 (조각 5, 명세 「승격된 줄이 들어가는 곳」)
//
// 4dd context가 그 노드의 지시문 뒤 「승격된 주의점」 칸에 넣는 줄이다. 지시문 파일은 고치지 않고, 원장 node_end의 loaded에
// 학습 ID가 남아 줄마다 효과를 셀 수 있다.
//
// 3단계: 시험 세트가 같은 하네스 커밋에 시험 중인 줄 하나만 더한 후보와 지금 규칙을 견줄 수 있게, 다시 돌리는 실행에
//        넣을 주의점 목록을 파일로 넘긴다(환경 변수 FOURDD_NOTES). 이 목록이 있으면 그것만 넣는다.
// 4단계: 목록이 없으면 승격된 주의점을 넣는다. 넣기 직전에 근거가 원장에 있는지, 그 노드 지시문이 승격 때와 같은지,
//        노드마다 크기 예산(두 층 합쳐 5줄·600자) 안인지 본다. 어긋난 줄은 넣지 않고 정리 대상으로 알린다(4dd learn list, 승격 검토 페이지).
//        스프린트 안에서는 규칙이 바뀌지 않게, 스프린트를 열 때 넣기로 정한 목록(원장 sprint start의 notes)만 넣는다.
// 5단계: 공통 층(하네스 저장소의 learnings.yaml)도 함께 읽는다. 차례는 프로젝트 층이 먼저, 그다음 공통 층이다.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";
import { git } from "./git.ts";
import { loadConfig } from "./config.ts";
import { readEvents, type LedgerEvent } from "./ledger.ts";
import { instructionPath, loadNodes, type NodeSet } from "./nodes.ts";
import { readLearnings, type Learning } from "./retro.ts";
import { loadState } from "./state.ts";

export interface Note {
  /** 학습 ID (L5, 공통 층은 LC1) */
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

/** 글의 짧은 해시 (맥락의 loaded와 같은 셈: sha256 앞 12자) */
export const shortHash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);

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

/** 그 노드 지시문의 해시 (승격할 때 남기고, 넣기 직전에 견줌). 지시문이 없으면 null */
export function instructionHash(nodes: NodeSet, node: string): string | null {
  const p = instructionPath(nodes, node);
  return p && existsSync(p) ? shortHash(readFileSync(p, "utf8")) : null;
}

/** 공통 층의 항목 (5단계, 하네스 저장소의 learnings.yaml). 형식은 프로젝트 층과 같고 scope common, 어디서 왔나(from)를 둔다 */
export interface CommonLearning extends Learning {
  from?: { project: string; root_commit?: string; id: string; harness?: string };
  /** 다른 프로젝트에서 다시 견준 결과 (사람이 승인해 「공통」이 되거나 빠질 때 남김) */
  checks?: { project: string; compare?: string; verdict: string; at: string }[];
}

/** 주의점이 될 수 있는 항목을 주의점으로 */
export const toNote = (l: Learning): Note => ({ id: l.id, node: l.node!, line: l.line!, layer: l.scope === "common" ? "common" : "project" });

export type NoteIssueReason = "stale" | "no_evidence" | "budget";
export interface NoteIssue {
  id: string;
  node: string;
  layer: "project" | "common";
  reason: NoteIssueReason;
  detail: string;
}
export const ISSUE_WORD: Record<NoteIssueReason, string> = { stale: "지시문이 승격 때와 다름 (다시 시험할 대상)", no_evidence: "근거가 원장에 없음", budget: "크기 예산을 넘음" };

export interface Budget {
  lines: number;
  chars: number;
}

/** 노드마다 주의점 크기 예산 (설정 learn.budget_lines·budget_chars, 기본 5줄·600자). 두 층을 합쳐 센다 */
export function budgetOf(root: string): Budget {
  try {
    const l = loadConfig(root).learn;
    return { lines: l?.budget_lines ?? 5, chars: l?.budget_chars ?? 600 };
  } catch {
    return { lines: 5, chars: 600 };
  }
}

/** 원장에 있는 ID (근거 확인): 이벤트의 id와 노드 실행 */
function ledgerIds(events: LedgerEvent[]): Set<string> {
  const ids = new Set<string>();
  for (const e of events) {
    const id = (e as { id?: unknown }).id;
    if (typeof id === "string") ids.add(id);
  }
  return ids;
}

const byPromotion = (a: Learning, b: Learning) => (a.approved?.at ?? "").localeCompare(b.approved?.at ?? "") || Number(a.id.replace(/\D/g, "")) - Number(b.id.replace(/\D/g, ""));

/** 공통 층 파일을 바꿔 끼우는 환경 변수 (시험용). 없으면 하네스 저장소의 learnings.yaml */
export const COMMON_ENV = "FOURDD_COMMON";

/** 공통 층 파일 (하네스 폴더의 learnings.yaml, 5단계) */
export function commonFile(env: NodeJS.ProcessEnv = process.env): string {
  return env[COMMON_ENV] ?? fileURLToPath(new URL("../learnings.yaml", import.meta.url));
}

/** 공통 층 (5단계): 모든 프로젝트의 4dd context가 함께 읽는다. 사람이 승인할 때만 바뀐다 */
export function readCommonLayer(_root?: string, env: NodeJS.ProcessEnv = process.env): CommonLearning[] {
  const f = commonFile(env);
  if (!existsSync(f)) return [];
  const list = parse(readFileSync(f, "utf8")) as unknown;
  return Array.isArray(list) ? (list as CommonLearning[]).filter((l) => l && typeof l.id === "string") : [];
}

/** 이 프로젝트가 누구인가 (공통 층의 from과 견줌): 폴더 이름과 첫 커밋. 같은 저장소를 꺼낸 시험 세트의 폴더도 같은 프로젝트다 */
export function projectIdentity(root: string): { project: string; root_commit?: string } {
  let rootCommit: string | undefined;
  try {
    rootCommit = git(root, ["rev-list", "--max-parents=0", "HEAD"]).trim().split("\n").pop() || undefined;
  } catch {
    rootCommit = undefined;
  }
  return { project: basename(root), ...(rootCommit ? { root_commit: rootCommit } : {}) };
}

/** 이 프로젝트에서 공통 층으로 올린 줄인가 (그 줄은 프로젝트 층이 이미 넣음) */
export function fromThisProject(root: string, l: CommonLearning): boolean {
  if (!l.from) return false;
  const me = projectIdentity(root);
  return l.from.root_commit && me.root_commit ? l.from.root_commit === me.root_commit : l.from.project === me.project;
}

/** 공통 층 항목 가운데 이 프로젝트에 넣을 것: 공통(시험 중)과 공통, 이 프로젝트에서 올린 줄은 빼고 */
function commonForProject(root: string, list: CommonLearning[]): CommonLearning[] {
  return list.filter((l) => (l.status === "trial" || l.status === "promoted") && l.node && l.line && !fromThisProject(root, l)).map((l) => ({ ...l, scope: "common" }));
}

/**
 * 지금 넣을 승격된 주의점 (두 층). 프로젝트 층(승격된 항목, 승격 순서)이 먼저, 그다음 공통 층.
 * 근거가 원장에 없거나(프로젝트 층만 봄: 공통 층의 근거는 다른 프로젝트의 원장에 있음), 지시문이 승격 때와 다르거나,
 * 노드의 크기 예산을 넘는 줄은 넣지 않고 issues로 알린다
 */
export function activeNotes(root: string, nodes: NodeSet = loadNodes(), budget: Budget = budgetOf(root), events?: LedgerEvent[]): { notes: Note[]; issues: NoteIssue[] } {
  const ids = ledgerIds(events ?? readEvents(root).events);
  // 프로젝트 층: 승격된 항목 (공통 층 항목을 이 프로젝트에서 다시 견주려고 둔 사본(scope common)은 빼고)
  const project = readLearnings(root).filter((l) => l.status === "promoted" && (l.scope ?? "project") === "project" && l.node && l.line).sort(byPromotion);
  const common = commonForProject(root, readCommonLayer(root)).sort(byPromotion);
  const notes: Note[] = [];
  const issues: NoteIssue[] = [];
  const used = new Map<string, Budget>();
  for (const l of [...project, ...common]) {
    const layer = l.scope === "common" ? ("common" as const) : ("project" as const);
    const node = l.node!;
    const line = l.line!;
    const now = instructionHash(nodes, node);
    if (l.instruction_hash && now && now !== l.instruction_hash) {
      issues.push({ id: l.id, node, layer, reason: "stale", detail: `${node} 지시문이 승격 때(${l.instruction_hash.slice(0, 8)})와 다릅니다 (${now.slice(0, 8)})` });
      continue;
    }
    if (layer === "project" && !l.evidence.some((x) => ids.has(x))) {
      issues.push({ id: l.id, node, layer, reason: "no_evidence", detail: `근거 ${l.evidence.join(", ") || "(없음)"}가 원장에 없습니다` });
      continue;
    }
    const u = used.get(node) ?? { lines: 0, chars: 0 };
    if (u.lines + 1 > budget.lines || u.chars + line.length > budget.chars) {
      issues.push({ id: l.id, node, layer, reason: "budget", detail: `${node}의 주의점이 예산(${budget.lines}줄·${budget.chars}자)을 넘습니다 (지금 ${u.lines}줄·${u.chars}자, 이 줄 ${line.length}자)` });
      continue;
    }
    used.set(node, { lines: u.lines + 1, chars: u.chars + line.length });
    notes.push(toNote(l));
  }
  return { notes, issues };
}

/** 스프린트를 열 때 정한 주의점 목록 (원장 sprint start의 notes). 열린 스프린트가 없거나 목록을 남기지 않은 옛 스프린트면 null */
export function sprintNotes(events: LedgerEvent[], sprint: string | null): string[] | null {
  if (!sprint) return null;
  const start = events.find((e): e is Extract<LedgerEvent, { type: "sprint" }> => e.type === "sprint" && e.action === "start" && e.id === sprint);
  return start?.notes ?? null;
}

/**
 * 이 노드에 넣을 주의점. 넘겨받은 목록(시험 세트)이 있으면 그것만. 아니면 열린 스프린트를 열 때 정한 목록(스프린트 안에서는 규칙이
 * 바뀌지 않음), 스프린트 밖(Stage 0, 제품 목표)이면 지금 승격된 주의점. 어느 쪽이든 지시문이 승격 때와 다르면 넣지 않는다
 */
export function notesFor(nodeId: string, env: NodeJS.ProcessEnv = process.env, root?: string, nodes?: NodeSet): Note[] {
  const overlay = overlayNotes(env);
  if (overlay) return overlay.filter((n) => n.node === nodeId);
  if (!root || !existsSync(root)) return [];
  const set = nodes ?? loadNodes();
  const events = readEvents(root).events;
  const fixed = sprintNotes(events, loadState(root).state.sprint);
  if (!fixed) return activeNotes(root, set, budgetOf(root), events).notes.filter((n) => n.node === nodeId);
  const items = [...readLearnings(root), ...readCommonLayer(root)];
  const now = instructionHash(set, nodeId);
  const out: Note[] = [];
  for (const id of fixed) {
    const l = items.find((x) => x.id === id);
    if (!l || l.node !== nodeId || !l.line) continue;
    if (l.instruction_hash && now && now !== l.instruction_hash) continue;
    out.push(toNote(l));
  }
  return out;
}

/** 맥락의 「승격된 주의점」 칸 */
export function notesSection(notes: readonly Note[]): string {
  return ["## 승격된 주의점", "지난 스프린트들에서 이 노드에 대해 배운 것입니다. 지시문과 함께 지킵니다.", ...notes.map((n) => `- ${n.line}`)].join("\n");
}
