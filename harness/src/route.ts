// 다음에 할 일 정하기. 원장만 보고 정하므로, 지휘 프로그램이 죽었다 살아나도 같은 답이 나온다.
//
//   일감: Stage 2에서는 작업(T4), Stage 0·1에서는 기능(password-reset, 작업이 아직 없음)
//   통과 → 파일 순서의 다음 노드 (판단 노드가 실패해 간 곳이면 then으로). 사람 승인 노드면 승인을 기다림
//   작업 노드 실패 → 같은 노드 다시
//   판단 노드 실패 → 실패 원인별로 갈 곳 (사람에게 가는 원인이나 앞 스테이지로 가는 원인이면 사람을 기다림)
//   사람 개입 뒤 → 승인이면 then, 힌트면 다시 시도, 분류 바로잡기면 새 원인의 경로로, 보류면 다음 작업
//     작업 노드(N24 등)가 횟수 제한을 넘었는데 사람이 앞 스테이지 원인(스펙·설계)으로 바로잡으면,
//     같은 스테이지 뒤 판단 노드(N26, N27)의 그 원인 경로를 쓴다 (사람 승인 뒤 N02 → N04 → 원래 작업의 N22)
//   검토 승인(조각 2) → 다음 노드. 앞 스테이지로 돌아갔던 작업이면 처음 실패한 곳의 then으로 돌아옴
//   조각 4: 스토리마다 Stage 0을 돌아 N04 승인까지 가고, Stage 0에 남은 기능이 없으면 승인된 기능을 모두 한 스프린트로 묶는다.
//     스프린트의 Stage 1은 N11(스프린트에 한 번) → 기능마다 N12~N14 → N15(스프린트에 한 번) 순서로 돈다.
//   조각 4: PO가 제품 목표를 말하면(4dd product) 하던 작업·스프린트가 끝난 뒤, 스토리의 Stage 0보다 먼저 N00을 돈다.
//     N00은 프로젝트가 일감이다(기능, 스프린트 없음). 통과하면 검토 승인을 기다리고, 되돌리면 PO의 말로 다시 쓴다.
//   조각 4: 스프린트의 백로그를 모두 끝내면 Stage 3(N31 → N31F → N32 → N33)을 스프린트에 한 번 돈다. 지휘 프로그램이 고를 작업이
//     없을 때 첫 노드를 시작하고(firstReviewNode), 그 뒤로는 원장의 Stage 3 기록으로 이어 간다. 끝나면 스프린트를 닫는다.
//     N33은 PO의 답(4dd feedback)을 기다렸다가 분류 세션을 돌린다. 분류된 새 요구·화면 수정·버그는 다음 스프린트의 스토리로 줄에 서고,
//     다시 연 기능(화면 수정·버그)의 Stage 0은 그 분류 뒤의 기록만 본다 (앞서 끝낸 N04 승인을 다시 쓰지 않음).

import { reopenIndex } from "./feedback.ts";
import { serviceComplete } from "./sprintreview.ts";
import type { LedgerEvent } from "./ledger.ts";
import { draftsPending } from "./draftplan.ts";
import { approvalNode, failRoute, getNode, goesBack, isProductNode, nextNode, onceDone, stageRoute, type Cause, type NodeSet, type WorkType } from "./nodes.ts";
import type { State } from "./state.ts";

export type Step =
  | { kind: "pick" }
  /** N04에서 승인된 기능을 모두 묶어 스프린트를 연다 (조각 4) */
  | { kind: "sprint" }
  /** 스프린트를 닫는다 (조각 4: 기능이 모두 빠짐) */
  | { kind: "end_sprint"; reason: string }
  /** feature: 스프린트의 Stage 1에서 기능마다 도는 노드의 기능 (조각 4) */
  | { kind: "node"; node: string; feature?: string }
  /** reason: 실패 원인, review(검토 승인을 기다림), story(스토리를 기다림), not_ready(N12), stopped */
  | { kind: "human"; node: string; reason: string }
  /** 서비스 완성 (조각 4): N44에서 PO가 승인했고 스프린트를 닫음. 더 돌지 않는다 */
  | { kind: "complete" };

type NodeEnd = Extract<LedgerEvent, { type: "node_end" }>;
type Human = Extract<LedgerEvent, { type: "human" }>;

const causeOf = (e: NodeEnd): Cause => e.cause ?? "code_bug";

/** N21로 가라는 것은 다음 작업을 고르라는 것이다 */
const toStep = (node: string): Step => (node === "N21" ? { kind: "pick" } : { kind: "node", node });

/** 판단 노드가 실패해 고치러 간 노드를 통과했을 때, then이 있으면 그리로 간다 (예: test_flaky → N22 → N26). */
function pendingThen(nodes: NodeSet, ends: NodeEnd[]): string | null {
  const last = ends.at(-1);
  if (!last) return null;
  for (let i = ends.length - 2; i >= 0; i--) {
    const e = ends[i];
    if (e.result === "fail" && nodes.nodes[e.node]?.kind === "decision") {
      const onlyRetries = ends.slice(i + 1, -1).every((x) => x.node === last.node);
      // 하네스가 갈 곳과 이어서 갈 곳을 직접 정해 두었으면 그것을 따른다 (N27 → N22 → N26)
      if (e.next) return e.next === last.node && e.then && onlyRetries ? e.then : null;
      const r = failRoute(nodes, e.node, causeOf(e));
      // 앞 스테이지로 간 경로의 then은 고친 노드 다음이 아니라 다음 승인 뒤에 쓴다
      if (r && nodes.nodes[r.goto] && nodes.nodes[r.goto].stage < nodes.nodes[e.node].stage) return null;
      return r && r.goto === last.node && r.then && onlyRetries ? r.then : null;
    }
    if (e.result === "pass" && e.node !== last.node) return null;
  }
  return null;
}

/** 원인이 정해진 실패 하나: 판단 노드의 실패, 또는 사람이 작업 노드(N24 등)의 원인을 바로잡은 것 */
type Failure = { node: string; cause: Cause };

/** 이 일감에서 원인이 정해진 실패를 원장 순서대로 */
function unitFailures(events: LedgerEvent[], nodes: NodeSet, state: State): Failure[] {
  const out: Failure[] = [];
  for (const e of events) {
    if (e.type === "node_end" && inUnit(e, state) && e.result === "fail" && nodes.nodes[e.node]?.kind === "decision") {
      out.push({ node: e.node, cause: causeOf(e) });
    } else if (e.type === "human" && e.kind === "reclassify" && e.cause && state.task && e.task === state.task) {
      out.push({ node: e.node, cause: e.cause });
    }
  }
  return out;
}

/** 앞 스테이지(스펙, 설계)로 돌아갔던 작업이 다시 승인받았을 때 돌아올 곳: 앞 스테이지로 보낸 마지막 실패 경로의 then */
function excursionReturn(nodes: NodeSet, failures: Failure[]): string {
  for (let i = failures.length - 1; i >= 0; i--) {
    const f = failures[i];
    const r = stageRoute(nodes, f.node, f.cause);
    if (r?.then && goesBack(nodes, f.node, r)) return r.then;
  }
  return "N21";
}

/** 실패한 노드를 다시 시도할 곳: 작업 노드는 그 노드, 판단 노드는 그 원인으로 고치러 가는 노드 */
function retryTarget(nodes: NodeSet, end: NodeEnd): string {
  if (getNode(nodes, end.node).kind === "work") return end.node;
  const r = failRoute(nodes, end.node, causeOf(end));
  return r && r.goto !== "human" ? r.goto : end.node;
}

/** 이 일감에서 통과한 뒤 갈 노드: 작업 유형에 켜지고, 프로젝트에 한 번인 노드는 이미 했으면 건너뜀 */
type Next = (id: string) => string | null;

function afterReview(nodes: NodeSet, h: Human, end: NodeEnd, failures: Failure[], state: State, next: Next): Step {
  const node = getNode(nodes, end.node);
  if (h.kind === "approve") {
    // Stage 2에서 돌아왔던 작업이면, 승인 뒤 원래 자리로 (스펙 → N22, 설계 → 다음 작업 고르기)
    if (state.task) return toStep(excursionReturn(nodes, failures));
    if (node.approve?.packet === "1-2") return { kind: "pick" };
    const after = next(end.node);
    return after ? toStep(after) : { kind: "pick" };
  }
  // 되돌림: 판단 노드(N04)는 원인별 경로로, 작업 노드(N15)는 사람이 고른 노드로
  if (node.kind === "decision") {
    // 사람이 고른 다른 출발점 (조각 6: N04 「디자인 시스템부터」 → N00F). PO 창구가 고를 수 있는지 이미 확인했다
    if (h.to) return { kind: "node", node: h.to };
    const r = h.cause ? failRoute(nodes, end.node, h.cause) : null;
    return r && r.goto !== "human" ? { kind: "node", node: r.goto } : { kind: "human", node: end.node, reason: "review" };
  }
  return h.to ? { kind: "node", node: h.to } : { kind: "human", node: end.node, reason: "review" };
}

function afterHuman(nodes: NodeSet, h: Human, end: NodeEnd, failures: Failure[], state: State, next: Next): Step {
  if (h.review && (h.kind === "approve" || h.kind === "reject")) return afterReview(nodes, h, end, failures, state, next);
  switch (h.kind) {
    case "story":
      // 스토리를 다시 받았다 (N12가 준비 안 됨으로 N01에 보냄): 스펙부터
      return { kind: "node", node: next("N01") ?? "N02" };
    case "hold":
      return { kind: "pick" };
    case "hint":
      return { kind: "node", node: retryTarget(nodes, end) };
    case "reclassify": {
      const cause = h.cause ?? causeOf(end);
      const r = stageRoute(nodes, end.node, cause);
      // 작업 노드는 같은 노드를 다시 한다. 다만 사람이 앞 스테이지 원인(스펙·설계)으로 바로잡으면 그 경로로 (사람 승인 뒤).
      // 작업 노드가 스스로 남기는 원인(N24의 test_wrong)으로 바로잡으면 사람의 바로잡기가 확인이므로 그 노드(N23)로 (조각 5)
      if (getNode(nodes, end.node).kind === "work" && r?.reviewer && r.goto !== "human") return { kind: "node", node: r.goto };
      if (getNode(nodes, end.node).kind === "work" && !goesBack(nodes, end.node, r)) return { kind: "node", node: end.node };
      if (!r || r.goto === "human" || r.confirm) return { kind: "human", node: end.node, reason: cause };
      return { kind: "node", node: r.goto };
    }
    default: {
      // 사람이 노드의 일을 확인하고 이어 갈 노드를 정했다 (approve --to)
      if (h.kind === "approve" && h.to) return { kind: "node", node: h.to };
      // approve, edit, reject: 사람이 고치거나 승인했다.
      const reason = h.reason ?? end.cause;
      const n = getNode(nodes, end.node);
      if (end.result === "fail" && n.kind === "decision" && !end.cause && n.otherwise) {
        // 원인 단어 없이 실패한 판단 노드(N12): 승인 뒤 otherwise의 then으로
        return toStep(n.otherwise.then ?? end.node);
      }
      if (n.kind === "work" && reason && reason !== "budget_exceeded" && reason !== "env") {
        // 사람이 작업 노드의 실패를 앞 스테이지 원인으로 바로잡고 승인했다: 그 노드부터 고친다
        const back = stageRoute(nodes, end.node, reason as Cause);
        if (back && goesBack(nodes, end.node, back)) return { kind: "node", node: back.goto };
      }
      if (!reason || reason === "budget_exceeded" || reason === "env" || n.kind === "work") {
        return { kind: "node", node: retryTarget(nodes, end) };
      }
      const r = failRoute(nodes, end.node, reason as Cause);
      // 앞 스테이지로 가는 원인을 사람이 승인했다: 그 노드부터 고친다 (then은 다음 승인 뒤에 씀)
      if (r?.confirm && r.goto !== "human") return { kind: "node", node: r.goto };
      return toStep(r?.then ?? (r && r.goto !== "human" ? r.goto : end.node));
    }
  }
}

/** 제품 목표(N00)를 돌 차례인가 (조각 4): PO가 말했고 승인 전이며, 하던 작업과 스프린트가 없음 */
export const productTurn = (s: State): boolean => s.product === "asked" && !s.task && !s.sprint;

/** 스프린트의 Stage 1을 도는 중인가 (조각 4) */
export const sprintPlanning = (s: State): boolean => !s.task && !!s.sprint && !s.sprint_planned;

/** 스프린트의 Stage 1 노드나 개발을 마친 뒤의 Stage 3 이후 노드면 그 스프린트 ID (조각 4: 노드 기록을 스프린트로 묶음) */
export function sprintTag(state: State, nodes: NodeSet, nodeId: string): string | undefined {
  const stage = nodes.nodes[nodeId]?.stage;
  if (sprintPlanning(state) && stage === 1) return state.sprint ?? undefined;
  if (!state.task && state.sprint && state.sprint_planned && stage !== undefined && stage >= 3) return state.sprint;
  return undefined;
}

const reviewNodes = (nodes: NodeSet) => nodes.order.filter((id) => nodes.nodes[id].stage >= 3 && !nodes.nodes[id].repeat);

/** 스프린트 리뷰(Stage 3 이후)를 도는 중인가: 개발을 마쳤고 원장에 그 스프린트의 Stage 3 기록이 있음 */
export function sprintReviewing(state: State, events: LedgerEvent[], nodes: NodeSet): boolean {
  if (state.task || !state.sprint || !state.sprint_planned) return false;
  return events.some((e) => e.type === "node_end" && e.task === null && e.sprint === state.sprint && (nodes.nodes[e.node]?.stage ?? 0) >= 3);
}

/** 백로그를 모두 끝낸 스프린트가 처음 돌 Stage 3 노드 (hold: 이 스프린트에서 건너뛸 노드). 없으면 null */
export function firstReviewNode(nodes: NodeSet, hold: (node: string) => boolean = () => false): string | null {
  return reviewNodes(nodes).find((id) => !hold(id)) ?? null;
}

/**
 * 스프린트 리뷰와 회고 (조각 4). Stage 3·4 노드를 파일 순서대로 한 번씩. 작업 노드라 실패하면 같은 노드를 다시 하고(횟수 제한은 지휘 프로그램),
 * 사람이 확인하거나 힌트를 주면 다시 한다. 사람의 답을 먼저 받는 노드(N33)는 기다린 뒤 PO의 답(feedback)이 오면 다시 돈다(분류 세션).
 * 사람 승인이 있는 마지막 노드(N44)는 통과하면, 그 스프린트의 진행도가 완성 조건을 모두 채웠고 열린 버그가 없을 때만 서비스 완성 승인을 기다린다.
 * 아니면 스프린트를 닫고 다음 스프린트로 간다. 승인하면 스프린트를 닫고 서비스 완성, 되돌리면 스프린트를 닫고 다음 스프린트의 스토리를 기다린다
 */
function decideReview(events: LedgerEvent[], nodes: NodeSet, state: State, hold: (node: string) => boolean): Step {
  const order = reviewNodes(nodes);
  const after = (id: string) => order.slice(order.indexOf(id) + 1).find((n) => !hold(n)) ?? null;
  const ends = events.filter((e): e is NodeEnd => e.type === "node_end" && e.task === null && e.sprint === state.sprint && (nodes.nodes[e.node]?.stage ?? 0) >= 3);
  const end = ends.at(-1)!;
  const since = events.slice(events.lastIndexOf(end) + 1);
  const humans = since.filter((e): e is Human => e.type === "human" && e.kind !== "opinion" && e.task === null && e.sprint === state.sprint);
  const human = humans.length > 0;
  const def = nodes.nodes[end.node];
  // 회고 다시 하기 (조각 5 9단계, 4dd retro again): 끝난 스프린트를 다시 열었으면 그 회고 노드부터 지금 하네스로 다시 한다
  const again = since.filter((e) => e.type === "sprint" && e.action === "retro" && e.id === state.sprint).at(-1);
  if (again?.type === "sprint" && again.node && nodes.nodes[again.node]) return { kind: "node", node: again.node };
  // 서비스 완성 검토 (N44): PO가 승인하면 서비스 완성, 되돌리면 다음 스프린트로
  const verdict = humans.filter((h) => !!h.review && (h.kind === "approve" || h.kind === "reject")).at(-1);
  if (def?.approve && end.result === "pass" && verdict) {
    return verdict.kind === "approve"
      ? { kind: "end_sprint", reason: "서비스 완성 (PO 승인)" }
      : { kind: "end_sprint", reason: "PO가 서비스 완성을 미룸: 다음 스프린트의 스토리를 기다림" };
  }
  const answered = !!nodes.nodes[end.node]?.answer && since.some((e) => e.type === "feedback" && e.sprint === state.sprint && e.by !== "stakeholder");
  if (human || (end.result === "wait" && answered)) return { kind: "node", node: end.node };
  if (end.result === "wait") return { kind: "human", node: end.node, reason: nodes.nodes[end.node]?.answer ? "review" : (end.cause ?? "env") };
  if (end.result === "pass") {
    if (def?.approve) {
      if (serviceComplete(events, state.sprint!)) return { kind: "human", node: end.node, reason: "review" };
      return { kind: "end_sprint", reason: "회고를 마침: 완성 조건이 남았거나 열린 버그가 있어 다음 스프린트로" };
    }
    const n = after(end.node);
    return n ? { kind: "node", node: n } : { kind: "end_sprint", reason: "스프린트 리뷰와 회고를 마침" };
  }
  return getNode(nodes, end.node).kind === "work" ? { kind: "node", node: end.node } : { kind: "human", node: end.node, reason: end.cause ?? "env" };
}

/** 이 일감의 노드 기록인가: 작업이 있으면 그 작업, 스프린트의 Stage 1이면 그 스프린트, 아니면 Stage 0을 도는 기능 (N00은 기능이 없어 빠짐) */
function inUnit(e: LedgerEvent, state: State): e is NodeEnd {
  if (e.type !== "node_end") return false;
  if (state.task) return e.task === state.task;
  if (sprintPlanning(state)) return e.task === null && e.sprint === state.sprint;
  return e.task === null && !e.sprint && !!e.feature && e.feature === state.planning;
}

/**
 * 이 일감에 남은 사람 개입인가 (조각 4: 다른 기능의 스토리가 줄에 들어와도 지금 일감의 다음 할 일을 바꾸지 않는다).
 * 제품 목표(N00)의 개입은 기능이 없지만 Stage 0을 도는 기능의 것이 아니다
 */
function unitHuman(e: LedgerEvent, state: State, nodes: NodeSet): e is Human {
  // PO가 아닌 사람의 의견(조각 4 7단계)은 다음 할 일을 바꾸지 않는다
  if (e.type !== "human" || e.kind === "opinion" || isProductNode(nodes, e.node)) return false;
  if (state.task) return e.task === state.task;
  if (sprintPlanning(state)) return e.task === null && e.sprint === state.sprint;
  return e.task === null && !e.sprint && (e.feature === undefined || e.feature === state.planning);
}

/** 스프린트의 Stage 1 (조각 4). N11·N15는 스프린트에 한 번(unit: sprint), 그 사이 노드는 기능마다 차례로 */
function decideSprint(events: LedgerEvent[], nodes: NodeSet, state: State, next: Next): Step {
  const feats = state.sprint_features;
  const stage1 = Object.keys(nodes.nodes).filter((id) => nodes.nodes[id].stage === 1);
  const perFeature = stage1.filter((id) => nodes.nodes[id].unit !== "sprint");
  const atSprint = (id: string) => nodes.nodes[id]?.unit === "sprint";
  const ends = events.filter((e): e is NodeEnd => inUnit(e, state));
  const end = ends.at(-1);
  // 기능마다 도는 노드를 아직 마치지 않은 첫 기능부터. 모두 마쳤으면 스프린트에 한 번 도는 마지막 노드(N15)
  const lastPer = perFeature.at(-1);
  const afterFeatures = (): Step => {
    if (!feats.length) return { kind: "end_sprint", reason: "스프린트의 기능이 모두 빠졌습니다" };
    const f = feats.find((x) => !ends.some((e) => e.node === lastPer && e.result === "pass" && e.feature === x));
    if (f && perFeature.length) return { kind: "node", node: perFeature[0], feature: f };
    const last = stage1.filter(atSprint).at(-1);
    return last ? { kind: "node", node: last } : { kind: "pick" };
  };
  const at = (node: string, feature?: string): Step => (atSprint(node) || !feature ? { kind: "node", node } : { kind: "node", node, feature });
  if (!end) return stage1.length ? at(stage1[0]) : { kind: "pick" };

  const idx = events.lastIndexOf(end);
  const human = events.slice(idx + 1).filter((e): e is Human => unitHuman(e, state, nodes)).at(-1);
  const node = getNode(nodes, end.node);
  // 그 노드의 기능이 스프린트에서 빠졌다 (스토리를 다시 받음, 보류): 남은 기능으로 이어 간다
  if (end.feature && !feats.includes(end.feature) && (!human || human.kind === "story" || human.kind === "hold")) return afterFeatures();
  if (human) {
    if (human.review && human.kind === "approve") return { kind: "pick" };
    if (human.review && human.kind === "reject") return human.to ? at(human.to, human.feature ?? feats[0]) : { kind: "human", node: end.node, reason: "review" };
    if (human.kind === "story" || human.kind === "hold") return afterFeatures();
    if (human.kind === "approve" && human.to) return at(human.to, end.feature);
    // 원인 단어 없이 실패한 판단 노드(N12)를 사람이 승인했다: 그 기능의 다음 노드로 (조각 2의 N01 대신, 스프린트에서는 이어 감)
    if (human.kind === "approve" && end.result === "fail" && node.kind === "decision" && !end.cause) {
      const n = next(end.node);
      return n && nodes.nodes[n]?.stage === 1 ? at(n, end.feature) : afterFeatures();
    }
    return at(end.node, end.feature);
  }
  if (end.result === "wait") return { kind: "human", node: end.node, reason: node.approve ? "review" : (end.cause ?? "env") };
  if (end.result === "pass") {
    if (node.approve) return { kind: "human", node: end.node, reason: "review" };
    if (atSprint(end.node)) return afterFeatures();
    const n = next(end.node);
    return n && nodes.nodes[n]?.stage === 1 && !atSprint(n) ? at(n, end.feature) : afterFeatures();
  }
  if (node.kind === "work") return at(end.node, end.feature);
  if (!end.cause && node.otherwise) return { kind: "human", node: end.node, reason: "not_ready" };
  return { kind: "human", node: end.node, reason: end.cause ?? "env" };
}

/**
 * 제품 목표 (조각 4). 마지막으로 받은 PO의 말(4dd product) 뒤의 N00 기록만 본다.
 * 아직 안 돌았으면 N00 · 통과하면 검토 승인을 기다림 · 실패, 되돌림, 힌트면 다시 (승인되면 상태가 approved라 여기 오지 않음)
 */
function decideProduct(events: LedgerEvent[], nodes: NodeSet, drafts = false): Step {
  const id = approvalNode(nodes, "product");
  if (!id) return { kind: "pick" };
  const since = events.findLastIndex((e) => e.type === "human" && e.kind === "product");
  const ends = events.slice(since + 1).filter((e): e is NodeEnd => e.type === "node_end" && e.node === id && e.task === null);
  const end = ends.at(-1);
  if (!end) return { kind: "node", node: id };
  // PO의 다시·다듬기 요청(조각 6 시안)은 제품 목표를 다시 쓰지 않고 시안 차례만 연다
  const human = events.slice(events.lastIndexOf(end) + 1).some((e) => e.type === "human" && e.kind !== "opinion" && e.kind !== "drafts" && e.node === id && e.task === null);
  if (human) return { kind: "node", node: id };
  if (end.result === "fail") return { kind: "node", node: id };
  // 조각 6 (2026-12-04 오너 결정): 화면이 있는 프로젝트는 검토 대기 전에 N00F의 시안 차례(레퍼런스 → 시안 3개)를 돈다
  if (drafts && draftsPending(events)) return { kind: "node", node: DRAFT_NODE };
  return { kind: "human", node: id, reason: "review" };
}

/** 시안 차례를 도는 노드 (디자인 시스템 노드의 부분 차례) */
export const DRAFT_NODE = "N00F";

/**
 * hold: 지금은 건너뛸 노드 (지휘 프로그램이 파일을 보고 정함). 조각 3: 스펙에 물을 것이 남았으면 디자인 노드를 건너뛰고
 * N04에서 먼저 묻는다. 답을 받아 스펙이 정해진 뒤에 화면을 한 번만 그린다.
 */
export function decideNext(events: LedgerEvent[], nodes: NodeSet, workType: WorkType, state: State, hold: (node: string) => boolean = () => false, opts: { drafts?: boolean } = {}): Step {
  const once = onceDone(nodes, events);
  const skip = (n: string) => once(n) || hold(n);
  const next: Next = (id) => nextNode(nodes, id, workType, skip);
  if (state.status === "waiting_human" && state.waiting) return { kind: "human", node: state.waiting.node, reason: state.waiting.reason };
  if (state.status === "stopped") return { kind: "human", node: state.node ?? "N21", reason: "stopped" };
  if (productTurn(state)) return decideProduct(events, nodes, !!opts.drafts);
  if (sprintPlanning(state)) return decideSprint(events, nodes, state, next);
  if (sprintReviewing(state, events, nodes)) return decideReview(events, nodes, state, hold);
  // 서비스 완성 뒤에는 돌지 않는다 (PO가 제품 목표를 다시 말하면 productTurn으로 다시 연다)
  if (state.project_done) return { kind: "complete" };
  if (!state.task && !state.planning) return !state.sprint && state.approved.length ? { kind: "sprint" } : { kind: "pick" };

  // 다시 연 기능(스프린트 리뷰의 화면 수정·버그)의 Stage 0은 다시 연 뒤의 기록만 본다: 스펙(N02)부터 다시 돌고 N04 승인을 새로 받는다
  if (!state.task) events = events.slice(reopenIndex(events, state.planning) + 1);
  const idx = events.findLastIndex((e) => inUnit(e, state));
  // 기능의 첫 노드: 스토리(N01) 다음
  if (idx < 0) return state.task ? { kind: "pick" } : { kind: "node", node: next("N01") ?? "N02" };
  const end = events[idx] as NodeEnd;
  const ends = events.filter((e): e is NodeEnd => inUnit(e, state));
  const human = events.slice(idx + 1).filter((e): e is Human => unitHuman(e, state, nodes)).at(-1);
  if (human) return afterHuman(nodes, human, end, unitFailures(events, nodes, state), state, next);

  const node = getNode(nodes, end.node);
  if (end.result === "wait") return { kind: "human", node: end.node, reason: node.approve ? "review" : (end.cause ?? "env") };
  if (end.result === "pass") {
    if (end.task_done) return { kind: "pick" };
    // 사람 승인이 있는 작업 노드(N15)는 통과하면 검토 승인을 기다린다
    if (node.approve) return { kind: "human", node: end.node, reason: "review" };
    // 이미 충족: 앞 작업의 구현으로 시나리오가 이미 통과하면 정해진 곳(N26)으로 바로 간다.
    const metTarget = end.already_met ? node.gate?.already_met : undefined;
    if (metTarget) return { kind: "node", node: metTarget };
    const then = pendingThen(nodes, ends);
    if (then) return toStep(then);
    const after = next(end.node);
    return after ? toStep(after) : { kind: "pick" };
  }
  // 실패
  if (node.kind === "work") {
    // 작업 노드가 남기고 리뷰 세션이 확인한 원인은 정해진 노드로 (조각 5: N24의 test_wrong → N23). 그 밖에는 같은 노드를 다시
    const claimed = end.cause ? failRoute(nodes, end.node, end.cause) : null;
    return { kind: "node", node: claimed?.reviewer && claimed.goto !== "human" ? claimed.goto : end.node };
  }
  // 하네스가 원인 경로 대신 갈 곳을 정해 두었으면 그리로 (N27이 인수 테스트를 고치라고 함 → N22)
  if (end.next) return { kind: "node", node: end.next };
  // 원인 단어 없이 실패하는 판단 노드 (N12 → 사람)
  if (!end.cause && node.otherwise) {
    return node.otherwise.goto === "human" ? { kind: "human", node: end.node, reason: "not_ready" } : toStep(node.otherwise.goto);
  }
  const r = failRoute(nodes, end.node, causeOf(end));
  if (!r || r.goto === "human" || r.confirm) return { kind: "human", node: end.node, reason: causeOf(end) };
  return { kind: "node", node: r.goto };
}
