// 진행 요약 N2D (조각 4 명세 「진행 요약 (N2D)」, 용어집 「반복 노드」)
//
// 스크럼의 데일리 스크럼 자리다. 하네스가 원장과 파일로 만들어 토큰을 쓰지 않는다.
//   언제: 실행이 멈출 때마다(사람 대기, 끝, 오류), 실행이 이어지면 그날 처음 끝난 작업 뒤에 한 번
//   어디: .4dd/progress.md, 4dd progress. 창구가 맨 위 「PO에게 전할 말」 두세 줄을 PO에게 전한다
// 원장에서 언제든 다시 만들 수 있으므로 원장에 따로 남기지 않는다 (git에도 올리지 않음).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DIR, readEvents, type LedgerEvent } from "./ledger.ts";
import { getNode, type NodeSet } from "./nodes.ts";
import { readSprint, readText } from "./plan.ts";
import { readProduct } from "./product.ts";
import { ownCosts } from "./report.ts";
import { lastProgress } from "./sprintreview.ts";
import { featureTitle } from "./review.ts";
import { loadState, type State } from "./state.ts";
import { checkProject, scenariosForTask } from "./trace.ts";

export const PROGRESS_FILE = `${DIR}/progress.md`;

/** 이 컴퓨터 시간대의 날짜 (YYYY-MM-DD). 「하루 한 번」을 이것으로 가른다 */
export const localDay = (d: Date): string => d.toLocaleDateString("sv-SE");
const localTime = (d: Date): string => d.toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });

export interface DoneTask {
  task: string;
  title: string;
  feature: string | null;
  day: string;
  /** 판단 노드와 작업 노드가 한 번도 실패하지 않았나 */
  firstTry: boolean;
  backtracks: number;
}

export interface Blocker {
  /** review: 검토 승인 · story: 스토리를 다시 기다림 · budget: 횟수 제한 · human: 그 밖의 사람 확인 · held: 보류 · stopped: 멈춤 */
  kind: "review" | "story" | "budget" | "human" | "held" | "stopped";
  /** 사람이 읽는 말 (노드 ID 없이) */
  text: string;
  node?: string;
  unit?: string;
}

export interface Progress {
  day: string;
  time: string;
  run: string | null;
  /** 실행이 멈춘 이유 (run_end). 실행 중에 만든 요약이면 null */
  reason: string | null;
  product: { status: State["product"]; goal: string | null; conditions: string[] };
  /** 마지막 N32가 센 완성 조건 진행도 (조각 4 4단계). 없으면 null */
  filled: { sprint: string; filled: string[]; total: number } | null;
  sprint: { id: string; planned: boolean; features: string[] } | null;
  done: DoneTask[];
  today: DoneTask[];
  /** 이번 스프린트 백로그 (스프린트 파일이 없으면 모든 작업) */
  backlog: { total: number; done: number; left: { task: string; title: string }[] };
  scenarios: string[];
  blocked: Blocker[];
  costUsd: number;
  minutes: number;
  humans: number;
  next: string;
  /** PO에게 전할 말 두세 줄 (노드 ID와 명령 없이) */
  po: string[];
}

const REASON_WORD: Record<string, string> = { done: "남은 일이 없어 끝남", wait_human: "사람을 기다려 멈춤", paused: "작업 수 한도로 잠시 멈춤", stopped: "멈춤 (사람이 고쳐야 함)", error: "하네스 오류로 멈춤" };

const CAUSE_WORD: Record<string, string> = {
  budget_exceeded: "여러 번 고쳐도 통과하지 못했습니다",
  env: "실행 환경(기기, 빌드 도구, 세션) 문제로 멈췄습니다",
  spec_ambiguous: "스펙이 모호해 확인이 필요합니다",
  spec_missing_state: "스펙에 빠진 경우가 있어 확인이 필요합니다",
  design_missing_state: "화면에 빠진 상태가 있어 확인이 필요합니다",
  design_wrong: "화면 디자인이 맞지 않아 확인이 필요합니다",
  arch_wrong: "설계를 바꿔야 해 개발자 확인이 필요합니다",
  not_ready: "스펙이나 시나리오가 아직 준비되지 않았습니다",
  stopped: "멈췄습니다",
};

/** 기다리는 검토가 무엇인지 평범한 말로 */
function reviewWhat(root: string, nodes: NodeSet, state: State, node: string): string {
  const packet = nodes.nodes[node]?.approve?.packet;
  if (packet === "product") return "제품 목표와 완성 조건";
  if (packet === "done") return "서비스 완성";
  const feature = state.planning ?? state.feature;
  if (packet === "1-2") return `${state.sprint ?? (feature ? featureTitle(root, feature) : "")} 스프린트 계획`.trim();
  return feature ? `「${featureTitle(root, feature)}」의 요구사항과 시나리오` : "스펙과 시나리오";
}

/**
 * PO에게 전하는 줄에 쓰는 작업 이름: 작업 목록 줄의 「제목 — 설명」에서 제목만, 코드 표시(`)는 빼고, 길면 줄인다.
 * (조각 4 9단계: 실제 N14가 쓴 작업 줄은 파일 경로와 함수 이름이 든 긴 설명이라 PO 줄이 읽히지 않았음)
 */
export function poTaskName(title: string): string {
  const head = title.split(/\s+[—–]\s+/)[0].replace(/`/g, "").trim();
  return head.length > 40 ? `${head.slice(0, 39).trimEnd()}…` : head;
}

export function buildProgress(root: string, nodes: NodeSet, opts: { now?: Date; run?: string | null; reason?: string | null } = {}): Progress {
  const now = opts.now ?? new Date();
  const { events } = readEvents(root);
  const { state } = loadState(root);
  const traces = checkProject(root);
  const tasks = new Map(traces.flatMap((t) => t.tasks.map((k) => [k.id, { title: k.title, checked: k.done, feature: t.dir.split("/").pop() ?? null, trace: t }] as const)));
  const ends = events.filter((e): e is Extract<LedgerEvent, { type: "node_end" }> => e.type === "node_end");

  const done: DoneTask[] = ends
    .filter((e) => e.task_done && e.task)
    .map((e) => {
      const fails = ends.filter((x) => x.task === e.task && x.result === "fail").length;
      const t = tasks.get(e.task!);
      return { task: e.task!, title: t?.title ?? e.task!, feature: t?.feature ?? null, day: localDay(new Date(e.ts)), firstTry: fails === 0, backtracks: fails };
    })
    .filter((d, i, all) => all.findIndex((x) => x.task === d.task) === i);
  const today = done.filter((d) => d.day === localDay(now));

  // 하네스가 끝낸 작업, 또는 하네스 전에 이미 체크된 작업 (시험 프로젝트의 로그인 기능)
  const isDone = (id: string) => state.done_tasks.includes(id) || done.some((d) => d.task === id) || !!tasks.get(id)?.checked;
  // 스프린트 ID가 없는 옛 스프린트 파일은, 그 작업이 원장에 없고 모두 끝나 있으면 하네스 전의 기록이라 세지 않는다
  // (조각 4 9단계: 조각 2의 회원 가입 스프린트가 남은 프로젝트에서 「아직 끝낸 작업이 없습니다. 이번 스프린트 작업 5개 가운데 5개」가 나왔음)
  const ledgerTasks = new Set(events.flatMap((e) => ("task" in e && typeof e.task === "string" ? [e.task] : [])));
  const readFile = readSprint(root);
  const stale = !!readFile && !readFile.id && readFile.backlog.every((id) => !ledgerTasks.has(id) && isDone(id));
  const sprintFile = stale ? null : readFile;
  const order = stale ? [] : sprintFile?.backlog.length ? sprintFile.backlog : [...tasks.keys()];
  const left = order.filter((id) => !isDone(id) && !state.held_tasks.includes(id)).map((id) => ({ task: id, title: tasks.get(id)?.title ?? id }));
  const scenarios = [...new Set(done.flatMap((d) => { const t = tasks.get(d.task); return t ? scenariosForTask(t.trace, d.task).map((s) => s.id) : []; }))];

  const blocked: Blocker[] = [];
  const w = state.waiting;
  if (w) {
    const unit = w.task ? `「${poTaskName(tasks.get(w.task)?.title ?? w.task)}」 작업` : null;
    if (w.reason === "review") {
      // 스프린트 리뷰 (조각 4 N33)는 승인이 아니라 PO의 답(피드백)을 기다린다
      const text = nodes.nodes[w.node]?.answer ? `${state.sprint ?? "이번"} 스프린트 리뷰 페이지에서 PO의 답(고칠 점, 새로 바라는 것, 「의견 없음」)을 기다립니다` : `${reviewWhat(root, nodes, state, w.node)} 검토 페이지에서 PO의 승인을 기다립니다`;
      blocked.push({ kind: "review", node: w.node, text });
    }
    else if (w.reason === "story") blocked.push({ kind: "story", node: w.node, text: "스토리를 다시 들려주시기를 기다립니다" });
    else blocked.push({ kind: w.reason === "budget_exceeded" ? "budget" : "human", node: w.node, ...(w.task ? { unit: w.task } : {}), text: `${unit ?? getNode(nodes, w.node).name}: ${CAUSE_WORD[w.reason] ?? `${w.reason}로 사람 확인을 기다립니다`}` });
  } else if (state.status === "stopped") {
    blocked.push({ kind: "stopped", text: "하네스가 멈췄습니다. 개발자가 원인을 고쳐야 다시 갑니다" });
  }
  for (const id of state.held_tasks) blocked.push({ kind: "held", unit: id, text: `「${poTaskName(tasks.get(id)?.title ?? id)}」 작업은 보류했습니다` });

  const costs = ownCosts(events);
  const costUsd = Math.round([...costs.values()].reduce((a, b) => a + b, 0) * 1000) / 1000;
  const minutes = Math.round(ends.reduce((a, e) => a + (e.minutes ?? 0), 0));
  const humans = events.filter((e) => e.type === "human" && e.by !== "script" && e.kind !== "story" && e.kind !== "product" && e.kind !== "opinion").length;

  const product = readProduct(root);
  const current = state.task ? tasks.get(state.task) : undefined;
  const next = w
    ? w.reason === "review"
      ? "PO가 검토 페이지에 답하면 이어 갑니다"
      : "사람이 확인하면 이어 갑니다"
    : state.project_done
      ? "서비스를 완성했습니다. 새로 바라는 것은 제품 목표부터 다시 정합니다"
      : state.status === "stopped"
      ? "개발자가 원인을 고친 뒤 이어 갑니다"
      : state.task
        ? `「${poTaskName(current?.title ?? state.task)}」 작업을 이어 갑니다`
        : state.product === "asked"
          ? "제품 목표와 완성 조건을 씁니다"
          : state.planning
            ? `「${featureTitle(root, state.planning)}」의 스펙부터 씁니다`
            : state.sprint && !state.sprint_planned
              ? `${state.sprint} 스프린트의 계획을 세웁니다`
              : state.approved.length
                ? "승인된 기능을 한 스프린트로 묶어 계획을 세웁니다"
                : left.length
                  ? `「${poTaskName(left[0].title)}」 작업을 합니다`
                  : "남은 작업이 없습니다. 새 스토리를 기다립니다";

  // PO에게 전할 말: 끝낸 일, 막힌 곳, 다음 (노드 ID와 명령 없이)
  const names = (xs: DoneTask[]) => xs.slice(0, 3).map((d) => `「${poTaskName(d.title)}」`).join(", ") + (xs.length > 3 ? ` 외 ${xs.length - 3}개` : "");
  const doneLine = today.length ? `오늘 작업 ${today.length}개를 끝냈습니다: ${names(today)}.` : done.length ? `오늘 끝낸 작업은 아직 없습니다 (지금까지 ${done.length}개).` : "아직 끝낸 작업이 없습니다.";
  const scope = sprintFile?.backlog.length ? `${sprintFile.id ?? "이번"} 스프린트` : "전체";
  const ofBacklog = order.length ? ` ${scope} 작업 ${order.length}개 가운데 ${order.filter(isDone).length}개가 끝났습니다.` : "";
  const lp = lastProgress(events);
  const filledText = lp ? ` 완성 조건 ${lp.total}개 가운데 ${lp.filled.length}개를 채웠습니다.` : "";
  const blockLine = blocked.filter((b) => b.kind !== "held").map((b) => b.text).join(" ") || "막힌 곳은 없습니다.";
  const po = [`${doneLine}${ofBacklog}${filledText}`, blockLine.endsWith(".") ? blockLine : `${blockLine}.`, `다음: ${next}.`];

  return {
    day: localDay(now),
    time: localTime(now),
    run: opts.run ?? null,
    reason: opts.reason ?? null,
    product: { status: state.product, goal: product?.goal ?? null, conditions: product?.conditions.map((c) => c.id) ?? [] },
    filled: lp ? { sprint: lp.sprint, filled: [...lp.filled], total: lp.total } : null,
    sprint: state.sprint ? { id: state.sprint, planned: state.sprint_planned, features: [...state.sprint_features] } : null,
    done,
    today,
    backlog: { total: order.length, done: order.filter(isDone).length, left },
    scenarios,
    blocked,
    costUsd,
    minutes,
    humans,
    next,
    po,
  };
}

const PRODUCT_WORD = { none: "아직 없음", asked: "PO의 말을 받음, 승인 전", approved: "승인됨" } as const;

export function renderProgress(p: Progress): string {
  const why = p.reason ? `${p.run ?? ""} ${REASON_WORD[p.reason] ?? p.reason}`.trim() : `${p.run ?? ""} 실행 중 (그날 처음 끝난 작업 뒤)`.trim();
  const row = (k: string, v: string) => `| ${k} | ${v.replace(/\|/g, "\\|")} |`;
  const lines = [
    "# 진행 요약",
    "",
    `> 만든 날: ${p.day} ${p.time} · ${why}`,
    "",
    "## PO에게 전할 말",
    ...p.po.map((l) => `- ${l}`),
    "",
    "## 한눈에",
    "| 항목 | 지금 |",
    "|---|---|",
    row("제품 목표", `${PRODUCT_WORD[p.product.status]}${p.product.goal ? ` · ${p.product.goal}` : ""}${p.product.conditions.length ? ` · 완성 조건 ${p.product.conditions.join(", ")}` : ""}`),
    ...(p.filled ? [row("완성 조건 진행도", `${p.filled.filled.length} / ${p.filled.total}${p.filled.filled.length ? ` (채움 ${p.filled.filled.join(", ")})` : ""} · ${p.filled.sprint} 검증`)] : []),
    ...(p.sprint ? [row("스프린트", `${p.sprint.id} · ${p.sprint.planned ? "Stage 2 개발" : "Stage 1 계획"} · ${p.sprint.features.join(", ") || "-"}`)] : []),
    row("작업", `끝 ${p.backlog.done} / ${p.backlog.total}${p.backlog.left.length ? ` · 남은 작업 ${p.backlog.left.map((t) => t.task).join(", ")}` : ""}`),
    row("통과한 시나리오", p.scenarios.length ? `${p.scenarios.length}개 (${p.scenarios.join(", ")})` : "-"),
    row("막힌 곳", p.blocked.length ? p.blocked.map((b) => b.text).join(" · ") : "없음"),
    row("지금까지", `비용 $${p.costUsd.toFixed(2)} · 에이전트 시간 ${p.minutes}분 · 사람 개입 ${p.humans}번`),
    row("다음에 할 일", p.next),
    "",
    "## 오늘 끝낸 작업",
    ...(p.today.length ? p.today.map((d) => `- ${d.task} ${d.title}${d.feature ? ` (${d.feature})` : ""} · ${d.firstTry ? "첫 차례에 통과" : `되돌림 ${d.backtracks}번`}`) : ["- 없음"]),
    "",
    "## 남은 작업",
    ...(p.backlog.left.length ? p.backlog.left.map((t) => `- ${t.task} ${t.title}`) : ["- 없음"]),
    "",
  ];
  return lines.join("\n");
}

export function writeProgress(root: string, nodes: NodeSet, opts: { now?: Date; run?: string | null; reason?: string | null } = {}): { file: string; text: string; progress: Progress } {
  const progress = buildProgress(root, nodes, opts);
  const text = renderProgress(progress);
  mkdirSync(join(root, DIR), { recursive: true });
  writeFileSync(join(root, PROGRESS_FILE), text, "utf8");
  return { file: PROGRESS_FILE, text, progress };
}

/** 마지막 진행 요약을 만든 날 (없으면 null). 「그날 처음 끝난 작업 뒤에 한 번」을 이것으로 가른다 */
export function progressDay(root: string): string | null {
  return /^> 만든 날: (\d{4}-\d{2}-\d{2})/m.exec(readText(root, PROGRESS_FILE) ?? "")?.[1] ?? null;
}
