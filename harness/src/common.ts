// 공통 층 (조각 5 5단계, 명세 「정한 것」의 공통 층, 「학습이 규칙이 되는 길」)
//
//   프로젝트 층 (.4dd/learnings.yaml) ─▶ 사람 승인 ─▶ 공통 층 (harness/learnings.yaml, 공통 (시험 중)) ─▶ 다른 프로젝트가 처음부터 씀
//   ─▶ 그 프로젝트의 시험 세트로 다시 견줌 (그 줄을 뺀 것과) ─▶ 나아지면 「공통」, 차이가 없거나 나빠지면 빼자고 사람에게 제안
//
// - 공통 층은 하네스 저장소의 파일 하나이고, 사람이 승인할 때만 바뀐다. 바꾸면 하네스 버전 끝자리를 올린다(커밋은 개발자가 함).
// - 공통 층 항목의 ID는 LC1, LC2… (프로젝트의 L 번호와 겹치지 않음). from에 어느 프로젝트(폴더 이름, 첫 커밋)의 어느 항목에서 왔는지 남긴다.
// - 다른 프로젝트에서 다시 견줄 때는 그 프로젝트의 학습 항목에 사본(scope: common, 같은 LC ID)을 두어, 시험·제안·승인을 프로젝트 층과 같은 길로 돌린다.
//   사본은 기록용이라 맥락에 넣지 않는다(넣는 것은 공통 층 파일의 항목).

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { stringify } from "yaml";
import { appendEvent } from "./ledger.ts";
import { loadNodes, type NodeSet } from "./nodes.ts";
import { COMMON_ENV, commonFile, fromThisProject, instructionHash, projectIdentity, readCommonLayer, type CommonLearning } from "./notes.ts";
import { readLearnings, writeLearnings, type Learning } from "./retro.ts";
import { bumpForCommonLayer } from "./version.ts";

const idNum = (id: string) => Number(id.replace(/\D/g, ""));
const today = () => new Date().toISOString();

/** 사람의 결정이 원장에 남길 것 (promote.ts의 HumanDecision과 같은 꼴) */
export interface CommonDecision {
  review?: string;
  channel?: "chat" | "terminal" | "page";
  who?: string;
  comment?: string;
  text_hash?: string;
  why?: string;
}

const pageOf = (d: CommonDecision) => ({ ...(d.review ? { review: d.review } : {}), ...(d.channel ? { channel: d.channel } : {}), ...(d.who ? { who: d.who } : {}), ...(d.comment ? { comment: d.comment } : {}), ...(d.text_hash ? { text_hash: d.text_hash } : {}) });

/**
 * 공통 층 파일을 쓴다. 하네스 저장소의 파일이면 nodes.yaml 버전 끝자리를 올린다(마지막 커밋과 같을 때만). 돌려주는 값: 올린 버전.
 * 시험(FOURDD_COMMON으로 바꿔 끼움)에서는 버전을 건드리지 않는다
 */
export function writeCommonLayer(list: CommonLearning[], env: NodeJS.ProcessEnv = process.env): string | null {
  const f = commonFile(env);
  mkdirSync(dirname(f), { recursive: true });
  const head = [
    "# 4DD 공통 층 (조각 5 5단계). 모든 프로젝트의 4dd context가 함께 읽는 승격된 주의점입니다.",
    "# 사람이 승인할 때만 바뀌고(4dd learn common, 승격 검토 페이지), 바꾸면 nodes.yaml의 version 끝자리를 올립니다. 손으로 고치지 않습니다.",
    "",
  ].join("\n");
  writeFileSync(f, head + (list.length ? stringify(list) : "[]\n"), "utf8");
  if (env[COMMON_ENV]) return null;
  try {
    return bumpForCommonLayer();
  } catch {
    return null;
  }
}

const nextCommonId = (list: CommonLearning[]) => `LC${list.reduce((n, l) => Math.max(n, /^LC\d+$/.test(l.id) ? idNum(l.id) : 0), 0) + 1}`;

/**
 * 프로젝트 층의 승격된 줄을 공통 층으로 올린다 (공통, 시험 중). 이미 이 프로젝트에서 올린 줄이면 그 ID를 돌려준다.
 * item은 호출하는 쪽의 학습 항목 목록의 항목이다(common_id를 적음, 쓰기는 호출하는 쪽)
 */
export function addToCommon(root: string, H: string, item: Learning, d: CommonDecision, sprint: string | null, nodes: NodeSet = loadNodes()): { id: string; bumped: string | null } {
  const list = readCommonLayer(root);
  const me = projectIdentity(root);
  const dup = list.find((c) => c.from?.id === item.id && fromThisProject(root, c));
  if (dup) {
    item.common_id = dup.id;
    return { id: dup.id, bumped: null };
  }
  const id = nextCommonId(list);
  const ih = item.instruction_hash ?? instructionHash(nodes, item.node!) ?? undefined;
  list.push({
    id,
    scope: "common",
    kind: item.kind,
    change: item.change,
    evidence: item.evidence,
    metric: item.metric,
    status: "trial",
    harness: H,
    verified_at: today().slice(0, 10),
    triage: "rule",
    node: item.node,
    line: item.line,
    from: { ...me, id: item.id, harness: H },
    approved: { by: "human", at: today(), ...(d.review ? { review: d.review } : {}) },
    ...(ih ? { instruction_hash: ih } : {}),
  });
  const bumped = writeCommonLayer(list);
  item.common_id = id;
  appendEvent(root, H, { type: "learning", id: item.id, action: "common", layer: "common", ...(item.node ? { node: item.node } : {}), grade: "human", ...(sprint ? { sprint } : {}), ...pageOf(d) });
  return { id, bumped };
}

/**
 * 공통(시험 중)인 항목을 이 프로젝트에서 다시 견줄 사본을 둔다 (scope common, 같은 LC ID, 시험 중).
 * 이 프로젝트에서 올린 줄, 이미 사본이 있는 줄은 건너뛴다. 더한 ID
 */
export function syncCommonMirrors(root: string, H: string): string[] {
  const list = readLearnings(root);
  const added: string[] = [];
  for (const c of readCommonLayer(root)) {
    if (c.status !== "trial" || !c.node || !c.line || fromThisProject(root, c) || list.some((l) => l.id === c.id)) continue;
    list.push({
      id: c.id,
      scope: "common",
      kind: c.kind,
      change: c.change,
      evidence: [],
      metric: c.metric,
      status: "trial",
      harness: H,
      verified_at: today().slice(0, 10),
      triage: "rule",
      triage_why: "공통 층(시험 중)을 이 프로젝트의 시험 세트로 다시 견줌",
      node: c.node,
      line: c.line,
      ...(c.instruction_hash ? { instruction_hash: c.instruction_hash } : {}),
    });
    added.push(c.id);
  }
  if (added.length) writeLearnings(root, list);
  return added;
}

/**
 * 다시 견준 결과로 공통 층을 바꾼다 (사람이 승인한 제안): confirm → 「공통」, uncommon → 공통 층에서 빼기(퇴역).
 * mirror는 호출하는 쪽의 학습 항목 목록의 사본이다(상태를 맞춤, 쓰기는 호출하는 쪽). 돌려주는 값: 올린 하네스 버전
 */
export function settleCommon(root: string, H: string, mirror: Learning, action: "confirm" | "uncommon", d: CommonDecision, sprint: string | null): string | null {
  const list = readCommonLayer(root);
  const entry = list.find((c) => c.id === mirror.id);
  const me = projectIdentity(root);
  const check = { project: me.project, ...(mirror.trial ? { compare: mirror.trial.compare, verdict: mirror.trial.verdict } : { verdict: "-" }), at: today() };
  let bumped: string | null = null;
  if (action === "confirm") {
    if (entry) {
      entry.status = "promoted";
      entry.checks = [...(entry.checks ?? []), check];
      bumped = writeCommonLayer(list);
    }
    mirror.status = "promoted";
    appendEvent(root, H, { type: "learning", id: mirror.id, action: "common", layer: "common", ...(mirror.node ? { node: mirror.node } : {}), grade: "human", ...(mirror.trial ? { compare: mirror.trial.compare, verdict: "better" as const } : {}), ...(sprint ? { sprint } : {}), ...pageOf(d) });
  } else {
    const reason = mirror.proposal?.reason ?? "human";
    if (entry) {
      entry.status = "retired";
      entry.retired = { reason, why: d.why ?? mirror.proposal?.why ?? "사람이 정함", ...(sprint ? { sprint } : {}) };
      entry.checks = [...(entry.checks ?? []), check];
      bumped = writeCommonLayer(list);
    }
    mirror.status = "retired";
    mirror.retired = { reason, why: d.why ?? mirror.proposal?.why ?? "사람이 정함", ...(sprint ? { sprint } : {}) };
    appendEvent(root, H, { type: "learning", id: mirror.id, action: "retire", layer: "common", ...(mirror.node ? { node: mirror.node } : {}), grade: "human", reason: reason as "worse", ...(sprint ? { sprint } : {}), ...pageOf(d) });
  }
  return bumped;
}

/** 4dd learn common <L…>: 사람이 정한 공통 층 올리기 (승격 검토 페이지의 제안이 없어도). 프로젝트 층의 승격된 줄만 */
export function commonByHuman(root: string, H: string, ids: readonly string[], d: CommonDecision, sprint: string | null): { done: string[]; problems: string[]; bumped: string | null } {
  const list = readLearnings(root);
  const done: string[] = [];
  const problems: string[] = [];
  let bumped: string | null = null;
  for (const id of ids) {
    const l = list.find((x) => x.id === id);
    if (!l) problems.push(`${id}는 학습 항목에 없습니다`);
    else if ((l.scope ?? "project") !== "project" || l.status !== "promoted" || !l.node || !l.line) problems.push(`${id}는 프로젝트 층의 승격된 주의점이 아닙니다 (${l.scope === "common" ? "공통 층 사본" : l.status})`);
    else {
      const r = addToCommon(root, H, l, d, sprint);
      bumped = r.bumped ?? bumped;
      delete l.proposal;
      done.push(`${id} → ${r.id}`);
    }
  }
  writeLearnings(root, list);
  return { done, problems, bumped };
}

/** 공통 층 목록 (4dd learn list): 상태와 이 프로젝트에서 넣는지 */
export function describeCommon(root: string): string[] {
  const list = readCommonLayer(root);
  const L = ["", `공통 층 ${list.length}개 (${commonFile()}):`];
  if (!list.length) return [...L, "- 없음"];
  const word: Record<string, string> = { trial: "공통 (시험 중)", promoted: "공통", retired: "퇴역" };
  for (const c of list) L.push(`- ${c.id} · ${word[c.status] ?? c.status} · ${c.node ?? "-"} 「${c.line ?? ""}」 · ${c.from ? `${c.from.project}의 ${c.from.id}에서` : "-"}${fromThisProject(root, c) ? " (이 프로젝트에서 올림: 프로젝트 층으로 넣음)" : ""}`);
  return L;
}
