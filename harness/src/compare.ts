// 프로젝트끼리 견주기 (조각 5 9단계, 완료 기준 「두 번째 프로젝트의 보고서가 첫 프로젝트와 견준 작업당 되돌림과 사람 개입을 보여 줌」).
// 원장만으로 두 프로젝트의 끝낸 작업을 작업 세션 도구와 작업 유형으로 묶어, 작업당 되돌림·사람 개입·판단 노드 첫 통과율을 나란히 놓는다.
// 줄지 않았으면 기계가 셀 수 있는 까닭 후보(도구가 다름, 화면 작업 비율, PO가 답한 물을 것, 개발자 개입의 원인)를 함께 적는다.
// 까닭을 정하는 것은 사람이다: 보고서는 후보만 보이고 판정하지 않는다.

import { basename } from "node:path";
import { loadConfig } from "./config.ts";
import { readEvents, type LedgerEvent } from "./ledger.ts";
import type { NodeSet } from "./nodes.ts";
import { featureOfTask, featureWorkType } from "./plan.ts";
import { taskMetrics, type TaskMetrics } from "./report.ts";

type Row = TaskMetrics & { agent: string; type: string };

export interface ProjectSide {
  name: string;
  rows: Row[];
  /** PO가 검토 페이지에서 되돌린 수(물을 것의 답 포함)와 받은 스토리 수 */
  poRejects: number;
  stories: number;
  /** 개발자 개입(by dev)의 원인 */
  devCauses: string[];
  /** 승격된 주의점이 맥락에 들어간 차례 수 (원장 loaded의 학습 ID) */
  loadedLearning: number;
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const backtracksOf = (t: TaskMetrics) => sum(Object.values(t.backtracks));

/** 원장의 node_start마다 그때의 작업 세션 도구 (앞선 run_start의 agent) */
function agentByRun(events: LedgerEvent[]): Map<string, string> {
  const out = new Map<string, string>();
  let agent = "-";
  for (const e of events) {
    if (e.type === "run_start") agent = e.agent;
    if (e.type === "node_start") out.set(e.id, agent);
  }
  return out;
}

export function projectSide(root: string, nodes: NodeSet): ProjectSide {
  const { events } = readEvents(root);
  const config = loadConfig(root);
  const agents = agentByRun(events);
  const done = [...new Set(events.flatMap((e) => (e.type === "node_end" && e.task && e.task_done ? [e.task] : [])))];
  const rows: Row[] = done.map((task) => {
    const first = events.find((e) => e.type === "node_start" && e.task === task);
    const feature = featureOfTask(root, task);
    return { ...taskMetrics(events, nodes, task), agent: first?.type === "node_start" ? (agents.get(first.id) ?? "-") : "-", type: featureWorkType(root, feature, config.work_type) };
  });
  const humans = events.filter((e): e is Extract<LedgerEvent, { type: "human" }> => e.type === "human");
  return {
    name: basename(root),
    rows,
    poRejects: humans.filter((h) => h.kind === "reject" && h.by !== "dev").length,
    stories: humans.filter((h) => h.kind === "story").length,
    devCauses: humans.filter((h) => h.by === "dev").map((h) => `${h.id} ${h.node}${h.task ? ` ${h.task}` : ""} ${h.kind}${h.reason ? ` (${h.reason})` : ""}`),
    loadedLearning: events.filter((e) => e.type === "node_end" && (e.loaded ?? []).some((l) => l.kind === "learning")).length,
  };
}

interface Group {
  tasks: number;
  backtracks: number;
  humans: number;
  firstPass: number | null;
  screens: number;
}

function group(rows: Row[]): Group {
  const n = rows.length || 1;
  const decisions = sum(rows.map((r) => r.decisions));
  return {
    tasks: rows.length,
    backtracks: round(sum(rows.map(backtracksOf)) / n),
    humans: round(sum(rows.map((r) => r.humans)) / n),
    firstPass: decisions ? round(sum(rows.map((r) => r.firstPass)) / decisions) : null,
    screens: rows.filter((r) => r.type !== "backend").length,
  };
}

const pct = (x: number | null) => (x === null ? "-" : `${Math.round(x * 100)}%`);

/** 두 프로젝트를 견준 보고서 칸 (b가 지금 프로젝트, a가 견줄 첫 프로젝트) */
export function renderProjectCompare(a: ProjectSide, b: ProjectSide): string {
  const agents = [...new Set([...a.rows, ...b.rows].map((r) => r.agent))].sort();
  const L: string[] = [
    `## 다른 프로젝트와 견줌 (${a.name} → ${b.name})`,
    "",
    "> 원장만으로 셉니다. 끝낸 작업을 작업 세션 도구로 묶습니다. 까닭 후보는 기계가 센 것이고, 까닭을 정하는 것은 사람입니다.",
    "",
    `| 묶음 | ${a.name} 작업 | ${b.name} 작업 | 작업당 되돌림 | 작업당 사람 개입 | 판단 노드 첫 통과율 |`,
    "|---|---|---|---|---|---|",
  ];
  const verdicts: string[] = [];
  for (const agent of ["전체", ...agents]) {
    const ga = group(agent === "전체" ? a.rows : a.rows.filter((r) => r.agent === agent));
    const gb = group(agent === "전체" ? b.rows : b.rows.filter((r) => r.agent === agent));
    if (!ga.tasks && !gb.tasks) continue;
    L.push(`| ${agent} | ${ga.tasks} | ${gb.tasks} | ${ga.tasks ? ga.backtracks : "-"} → ${gb.tasks ? gb.backtracks : "-"} | ${ga.tasks ? ga.humans : "-"} → ${gb.tasks ? gb.humans : "-"} | ${pct(ga.firstPass)} → ${pct(gb.firstPass)} |`);
    if (agent !== "전체" && ga.tasks && gb.tasks) {
      const fewer = gb.backtracks < ga.backtracks && gb.humans <= ga.humans;
      verdicts.push(`- ${agent}: 작업당 되돌림 ${ga.backtracks} → ${gb.backtracks}, 사람 개입 ${ga.humans} → ${gb.humans} · ${fewer ? "줄었습니다" : "줄지 않았습니다"}`);
    }
  }
  L.push("", "### 줄었나 (같은 도구끼리)");
  L.push(...(verdicts.length ? verdicts : ["- 같은 도구로 끝낸 작업이 두 프로젝트에 함께 있지 않아 견주지 못했습니다"]));
  const ga = group(a.rows);
  const gb = group(b.rows);
  L.push(
    "",
    "### 까닭 후보 (기계가 센 것)",
    `- 도구별 작업: ${a.name} ${agents.map((x) => `${x} ${a.rows.filter((r) => r.agent === x).length}`).join(", ")} · ${b.name} ${agents.map((x) => `${x} ${b.rows.filter((r) => r.agent === x).length}`).join(", ")}`,
    `- 화면 작업 비율: ${a.name} ${ga.screens}/${ga.tasks} · ${b.name} ${gb.screens}/${gb.tasks}`,
    `- PO가 검토 페이지에서 되돌린 수 / 받은 스토리: ${a.name} ${a.poRejects}/${a.stories} · ${b.name} ${b.poRejects}/${b.stories}`,
    `- 개발자 개입: ${a.name} ${a.devCauses.length}번${a.devCauses.length ? ` (${a.devCauses.join("; ")})` : ""} · ${b.name} ${b.devCauses.length}번${b.devCauses.length ? ` (${b.devCauses.join("; ")})` : ""}`,
    `- 승격된 주의점이 맥락에 들어간 차례: ${a.name} ${a.loadedLearning} · ${b.name} ${b.loadedLearning}`,
    "",
  );
  return L.join("\n");
}
