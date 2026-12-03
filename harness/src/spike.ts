// 스파이크 (조각 5 7단계, 프로필 spike)
//
//   4dd story --profile spike로 받은 스토리는 스토리 줄에 서지 않는다. 다음 4dd run이 맨 먼저:
//   1. 프로젝트를 임시 폴더에 꺼내고(git clone, 원래 프로젝트는 건드리지 않음) 새 원장으로 시작한다
//   2. 스토리 글로 작업 하나를 만든다: 요구사항 하나(스토리 글 그대로), 시나리오 하나(「스토리가 말한 결과를 확인한다」),
//      작업 하나, 빈 설계, 백로그가 그 작업 하나인 스프린트 파일. 작업 유형은 백엔드
//   3. 같은 지휘 프로그램으로 N21~N25를 돌리고 N25를 통과하면 멈춘다 (N26 이후와 Stage 0·1은 돌지 않음)
//   4. 그 원장으로 결과 보고(specs/spikes/<이름>.md)를 쓰고, 프로젝트 원장에 spike 이벤트 하나를 남긴 뒤 임시 폴더를 지운다
//   코드는 버린다. 프로젝트에는 결과 보고와 원장만 남는다. 스프린트의 백로그에 들지 않는다.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Adapter, Agent } from "./adapters.ts";
import type { Config } from "./config.ts";
import { git } from "./git.ts";
import { appendEvent, DIR, readEvents, type LedgerEvent } from "./ledger.ts";
import { computeBaseline, writeBaseline } from "./lock.ts";
import { loadConfig } from "./config.ts";
import type { NodeSet } from "./nodes.ts";
import { DESIGN_SECTIONS, SPRINT_FILE } from "./plan.ts";
import { npmInstall } from "./replay.ts";
import { nextIds } from "./trace.ts";
// run.ts도 이 파일을 부른다 (순환). 함수 안에서만 쓰므로 괜찮다
import { commitNode, runLoop } from "./run.ts";

export const SPIKE_DIR = "specs/spikes";
export const spikeReport = (feature: string) => `${SPIKE_DIR}/${feature}.md`;
/** spike가 도는 마지막 노드 */
export const SPIKE_LAST = "N25";

export interface SpikeOptions {
  root: string;
  nodes: NodeSet;
  config: Config;
  feature: string;
  adapter: Adapter;
  agent: Agent;
  log?: (line: string) => void;
  /** 꺼낸 프로젝트에 의존 패키지를 넣는 법 (기본 npm ci). 시험은 링크로 */
  install?: (root: string) => void;
}

export interface SpikeOutcome {
  result: "done" | "stopped" | "error";
  report: string;
  message: string;
}

/** 스파이크 스토리의 사람 이벤트와 PO의 말 */
function spikeStory(root: string, events: LedgerEvent[], feature: string): { id: string; text: string } {
  const e = events.filter((x): x is Extract<LedgerEvent, { type: "human" }> => x.type === "human" && x.kind === "story" && x.feature === feature && x.profile === "spike").at(-1);
  if (!e) throw new Error(`스파이크 스토리 ${feature}가 원장에 없습니다`);
  const file = join(root, DIR, "human", `${e.id}.md`);
  return { id: e.id, text: existsSync(file) ? readFileSync(file, "utf8").trim() : "" };
}

const firstLine = (text: string) => text.split("\n").map((l) => l.trim()).find(Boolean)?.slice(0, 80) ?? "스파이크";

/** 꺼낸 폴더에 스토리 글로 작업 하나를 만든다 (요구사항·시나리오·작업·빈 설계·스프린트 파일) */
function seedSpike(dest: string, feature: string, text: string, workType: string): { task: string; req: string; scenario: string } {
  const ids = nextIds(dest);
  const req = `R${ids.R}`;
  const scenario = `S${ids.S}`;
  const task = `T${ids.T}`;
  const put = (rel: string, body: string) => {
    mkdirSync(dirname(join(dest, rel)), { recursive: true });
    writeFileSync(join(dest, rel), body, "utf8");
  };
  const line = text.replace(/\s+/g, " ").trim();
  put(`specs/${feature}/story.md`, `# 스토리: ${feature} (spike)\n\n${workType === "feature" ? "작업 유형: backend\n\n" : ""}${text}\n`);
  put(
    `specs/${feature}/spec.md`,
    `# 요구사항 스펙: 스파이크 ${feature} (spike)\n\n## 목적\n${firstLine(text)}\n\n## 요구사항\n- ${req} ${line}\n\n## 범위 밖\n- 이 스파이크가 확인하는 것 밖의 기능\n\n## 제약\n- 스파이크라 코드는 버립니다. 결과 보고만 남깁니다.\n\n## 물을 것\n- 없음\n`,
  );
  put(`specs/${feature}/${feature}.feature`, `# language: ko\n기능: 스파이크 ${feature}\n\n  @${scenario} @${req}\n  시나리오: 스토리가 말한 결과를 확인한다\n    그러면 스토리가 말한 결과가 나온다\n`);
  put(`specs/${feature}/design.md`, `# 설계: 스파이크 ${feature}\n\n${DESIGN_SECTIONS.map((s) => `## ${s}\n스파이크라 미리 정하지 않습니다. 작업 세션이 스토리대로 정합니다.\n`).join("\n")}`);
  put(`specs/${feature}/tasks.md`, `# 작업 목록: 스파이크 ${feature}\n\n- [ ] ${task} 스파이크: ${firstLine(text)} (${req})\n`);
  put(SPRINT_FILE, `# 스프린트\n\n## 스프린트\nSP0\n\n## 목표\n스파이크 ${feature}\n\n## 기능\n- ${feature}\n\n## 백로그\n- ${task}\n`);
  return { task, req, scenario };
}

/** 임시 폴더의 원장으로 결과 보고를 쓴다 */
function renderReport(feature: string, story: { id: string; text: string }, task: string, events: LedgerEvent[], dest: string, result: SpikeOutcome["result"], note: string): { text: string; minutes: number; tokens: number; usd: number; stoppedAt: string | null } {
  const ends = events.filter((e): e is Extract<LedgerEvent, { type: "node_end" }> => e.type === "node_end" && (e.task === task || e.node === "N21"));
  const minutes = Math.round(ends.reduce((a, e) => a + e.minutes, 0) * 100) / 100;
  const tokens = ends.reduce((a, e) => a + (e.tokens ? e.tokens.input + e.tokens.output : 0), 0);
  const usd = Math.round(ends.reduce((a, e) => a + (e.cost_usd ?? 0), 0) * 1000) / 1000;
  const last = ends.at(-1);
  const stoppedAt = result === "done" ? null : (last?.node ?? null);
  const summary = (id: string | undefined) => {
    const f = id ? join(dest, DIR, "gates", `${id}.summary.md`) : "";
    return f && existsSync(f) ? readFileSync(f, "utf8").trim() : "";
  };
  const lastGate = [...ends].reverse().find((e) => existsSync(join(dest, DIR, "gates", `${e.id}.summary.md`)));
  const rows = ends.map((e) => `| ${e.node} | ${e.result === "pass" ? "통과" : e.result === "fail" ? "실패" : "멈춤"}${e.cause ? ` (${e.cause})` : ""} | ${e.minutes} | ${e.tokens ? (e.tokens.input + e.tokens.output).toLocaleString("en-US") : "-"} |`);
  const word = result === "done" ? `끝까지 감 (${SPIKE_LAST}까지 통과)` : result === "stopped" ? `멈춤 (${stoppedAt ?? "-"}에서)` : "하네스 오류";
  const text = [
    `# 스파이크 결과: ${feature}`,
    "",
    `> 하네스가 임시 폴더의 원장으로 썼습니다 · ${new Date().toISOString().slice(0, 16).replace("T", " ")} · 스토리 ${story.id} · 결과: ${word}. 코드는 임시 폴더와 함께 지웠습니다.`,
    "",
    "## 스토리 (PO의 말)",
    story.text || "(없음)",
    "",
    "## 한눈에",
    `- 결과: ${word}`,
    `- 작업: ${task} (Stage 0·1 없이 스토리 글로 만든 작업 하나, N21~N25)`,
    `- 시간 ${minutes}분 · 토큰 ${tokens.toLocaleString("en-US")}${usd ? ` · 표시 가격 $${usd}` : ""}`,
    ...(note ? [`- ${note}`] : []),
    "",
    "## 돈 노드",
    "| 노드 | 결과 | 시간(분) | 토큰 |",
    "|---|---|---|---|",
    ...rows,
    "",
    "## 마지막 관문 결과",
    "```",
    (lastGate ? summary(lastGate.id) : "") || "(없음)",
    "```",
    "",
  ].join("\n");
  return { text, minutes, tokens, usd, stoppedAt };
}

/** 의존 패키지를 링크로 넣는다 (시험용: 원래 프로젝트의 node_modules) */
export const linkInstall = (source: string) => (dest: string) => {
  for (const sub of ["", "mobile"]) {
    const from = join(source, sub, "node_modules");
    const to = join(dest, sub, "node_modules");
    if (existsSync(from) && !existsSync(to)) symlinkSync(from, to, "dir");
  }
};

/** 스파이크 하나를 돌린다. 프로젝트에는 결과 보고와 spike 이벤트를 남기고 커밋한다 */
export function runSpike(opts: SpikeOptions): SpikeOutcome {
  const { root, nodes, feature } = opts;
  const H = nodes.version;
  const before = readEvents(root).events;
  const story = spikeStory(root, before, feature);
  const tmp = mkdtempSync(join(tmpdir(), "4dd-spike-"));
  const dest = join(tmp, "proj");
  let result: SpikeOutcome["result"] = "error";
  let note = "";
  let task = "T0";
  let events: LedgerEvent[] = [];
  try {
    execFileSync("git", ["clone", "-q", root, dest], { stdio: ["ignore", "ignore", "pipe"] });
    // 새 원장으로 시작한다 (프로젝트의 하던 일·기다림과 상관없이 이 작업 하나만)
    for (const f of ["events.jsonl", "state.json", "progress.md"]) rmSync(join(dest, DIR, f), { force: true });
    const config = loadConfig(dest);
    const seeded = seedSpike(dest, feature, story.text, config.work_type);
    task = seeded.task;
    writeBaseline(dest, computeBaseline(dest, config));
    git(dest, ["add", "-A"]);
    git(dest, ["-c", "core.hooksPath=/dev/null", "commit", "-q", "--allow-empty", "-m", `spike: ${feature}\n\n4DD-Node: spike`]);
    if (existsSync(join(dest, ".githooks", "pre-commit"))) git(dest, ["config", "core.hooksPath", ".githooks"]);
    (opts.install ?? npmInstall)(dest);
    // 같은 지휘 프로그램으로 N21~N25
    const r = runLoop({ root: dest, adapter: opts.adapter, agent: opts.agent, maxTasks: 1, stopAfter: SPIKE_LAST, log: opts.log });
    events = readEvents(dest).events;
    const passed = events.some((e) => e.type === "node_end" && e.node === SPIKE_LAST && e.task === task && e.result === "pass");
    result = passed ? "done" : r.reason === "error" ? "error" : "stopped";
    if (!passed) note = `멈춘 까닭: ${r.message.split("\n")[0].slice(0, 200)}`;
  } catch (e) {
    result = "error";
    note = `하네스 오류: ${String((e as Error).message).split("\n")[0].slice(0, 200)}`;
    try {
      events = readEvents(dest).events;
    } catch {
      events = [];
    }
  }
  const rep = renderReport(feature, story, task, events, dest, result, note);
  rmSync(tmp, { recursive: true, force: true });
  const rel = spikeReport(feature);
  mkdirSync(join(root, SPIKE_DIR), { recursive: true });
  writeFileSync(join(root, rel), rep.text, "utf8");
  appendEvent(root, H, { type: "spike", feature, task, result, minutes: rep.minutes, tokens: rep.tokens, ...(rep.usd ? { cost_usd: rep.usd } : {}), report: rel, ...(rep.stoppedAt ? { node: rep.stoppedAt } : {}), review: story.id });
  commitNode(root, nodes, "N21", null, `SPIKE-${feature}`, `스파이크 결과 보고 (${feature})`, opts.config, null);
  const word = result === "done" ? "N25까지 끝까지 갔습니다" : result === "stopped" ? `${rep.stoppedAt ?? "중간"}에서 멈췄습니다` : "하네스 오류로 멈췄습니다";
  return { result, report: rel, message: `스파이크 ${feature}: ${word} (${rep.minutes}분, 토큰 ${rep.tokens.toLocaleString("en-US")}). 결과 보고 ${rel}. 코드는 지웠습니다` };
}
