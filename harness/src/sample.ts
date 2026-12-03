// 사람 표본 (조각 5 6단계, 하네스 설계 ⑦ 「사람 승인 줄이기」)
//
//   표본 자리: N12 준비 확인(통과한 기능)과 N29 작업 완료(설계의 「머지」, 오너 확인 2026-12-03).
//   실행을 멈추지 않는다. 정한 비율로 뽑은 것만 이미 있는 사람 페이지에 「표본」 카드로 붙인다 (N12 → N15 검토 페이지, N29 → N33 스프린트 리뷰 페이지).
//   뽑기는 표본 자리·스프린트·대상(기능이나 작업)으로 만든 해시라, 같은 원장이면 다시 돌려도 같은 것이 뽑힌다.
//   비율은 표본 자리마다 따로: 처음 50%. 지난번 바꾼 뒤 답한 표본의 최근 10개에서 고친 것이 없으면 반으로(최소 10%),
//   고친 것이 20%를 넘으면 두 배로(최대 100%). 답은 「그대로」(keep)나 「고칠 점」(fix)이고, 고칠 점은 하네스가 바로 버그로 분류한다.
//   기준 변경(스펙·디자인·기준값·횟수 제한·완성 조건)은 표본 자리가 아니라 지금처럼 늘 사람 승인으로 간다. 작업 중에 기준을 다시 승인받은
//   작업(앞 스테이지로 돌아가 N04·N15 승인)은 작업 완료 표본에서 비율과 상관없이 늘 뽑는다 (forced: criteria).

import { createHash } from "node:crypto";
import type { Config } from "./config.ts";
import { appendEvent, nextId, type LedgerEvent } from "./ledger.ts";
import type { NodeSet } from "./nodes.ts";

export type SampleEvent = Extract<LedgerEvent, { type: "sample" }>;

/** 비율을 바꿀지 볼 표본 수 */
export const SAMPLE_WINDOW = 10;
/** 고친 것이 이 비율을 넘으면 두 배로 */
export const FIX_RAISE = 0.2;

export interface SampleSettings {
  start: number;
  min: number;
}

export function sampleSettings(config: Pick<Config, "sample">): SampleSettings {
  return { start: config.sample?.start ?? 0.5, min: config.sample?.min ?? 0.1 };
}

/** 표본 자리인 노드와 카드를 붙일 페이지 */
export function samplePoints(nodes: NodeSet): Map<string, string> {
  return new Map(nodes.order.filter((id) => nodes.nodes[id].sample).map((id) => [id, nodes.nodes[id].sample!.page]));
}

const isDraw = (e: LedgerEvent): e is SampleEvent => e.type === "sample" && e.picked !== undefined;
const isAnswer = (e: LedgerEvent): e is SampleEvent => e.type === "sample" && !!e.answer;

export const sampleDraws = (events: LedgerEvent[]): SampleEvent[] => events.filter(isDraw);
export const sampleAnswers = (events: LedgerEvent[]): SampleEvent[] => events.filter(isAnswer);

const round = (x: number) => Math.round(x * 10_000) / 10_000;

export interface RateStep {
  /** 몇 번째 답 뒤에 바뀌었나 */
  after: number;
  from: number;
  to: number;
  fixes: number;
}

/**
 * 표본 자리의 지금 비율과 바뀐 기록. 답한 표본을 원장 순서대로 보며, 지난번 바꾼 뒤 답이 10개 이상이면 그 최근 10개로 본다:
 * 고친 것이 없으면 반으로(최소 min), 20%를 넘으면 두 배로(최대 1). 바꾸면 창을 비운다
 */
export function sampleRateHistory(events: LedgerEvent[], point: string, s: SampleSettings): { rate: number; steps: RateStep[] } {
  let rate = Math.max(s.min, Math.min(1, s.start));
  let window: boolean[] = [];
  const steps: RateStep[] = [];
  let n = 0;
  for (const a of sampleAnswers(events)) {
    if (a.point !== point) continue;
    n++;
    window.push(a.answer === "fix");
    if (window.length < SAMPLE_WINDOW) continue;
    const last = window.slice(-SAMPLE_WINDOW);
    const fixes = last.filter(Boolean).length;
    let next = rate;
    if (fixes === 0) next = Math.max(s.min, rate / 2);
    else if (fixes / SAMPLE_WINDOW > FIX_RAISE) next = Math.min(1, rate * 2);
    if (next !== rate) {
      steps.push({ after: n, from: round(rate), to: round(next), fixes });
      rate = next;
      window = [];
    }
  }
  return { rate: round(rate), steps };
}

export const sampleRate = (events: LedgerEvent[], point: string, s: SampleSettings): number => sampleRateHistory(events, point, s).rate;

/** 해시로 뽑기: 같은 표본 자리·스프린트·대상이면 늘 같은 값 (0 이상 1 미만) */
export function drawValue(point: string, sprint: string, target: string): number {
  const h = createHash("sha256").update(`${point}:${sprint}:${target}`).digest("hex");
  return parseInt(h.slice(0, 8), 16) / 0x1_0000_0000;
}

/**
 * 기준 변경이 있었던 작업인가: 그 작업을 고른 뒤(N21) 그 기능의 스펙·설계를 다시 승인받았다(패킷 0 → 1, 1 → 2).
 * 앞 스테이지로 돌아가 고친 작업이라, 끝낸 것을 사람이 늘 본다 (설계 ⑦: 기준 변경은 표본 비율을 0으로 낮추지 않음)
 */
export function criteriaChanged(events: LedgerEvent[], task: string, feature: string | null): boolean {
  if (!feature) return false;
  const start = events.findIndex((e) => e.type === "node_end" && e.node === "N21" && e.task === task);
  if (start < 0) return false;
  return events.slice(start + 1).some((e) => e.type === "packet" && (e.boundary === "0-1" || e.boundary === "1-2") && e.feature === feature);
}

export interface DrawInput {
  point: string;
  target: string;
  sprint: string;
  run?: string;
  forced?: "criteria";
}

/** 표본을 뽑아 원장에 남긴다 (뽑히지 않은 것도 비율과 함께 남김). 같은 자리·스프린트·대상은 한 번만 뽑는다 */
export function drawSample(root: string, H: string, config: Pick<Config, "sample">, events: LedgerEvent[], d: DrawInput): SampleEvent {
  const old = sampleDraws(events).find((e) => e.point === d.point && e.sprint === d.sprint && e.target === d.target);
  if (old) return old;
  const rate = sampleRate(events, d.point, sampleSettings(config));
  const picked = d.forced ? true : drawValue(d.point, d.sprint, d.target) < rate;
  return appendEvent(root, H, {
    type: "sample",
    id: nextId(events, "SM"),
    point: d.point,
    target: d.target,
    sprint: d.sprint,
    ...(d.run ? { run: d.run } : {}),
    rate,
    picked,
    ...(d.forced ? { forced: d.forced } : {}),
  }) as SampleEvent;
}

export interface SampleCard {
  draw: SampleEvent;
  answer: SampleEvent | null;
}

/** 이 스프린트에서 이 자리에 뽑힌 표본과 그 답 */
export function sampleCards(events: LedgerEvent[], sprint: string, point: string): SampleCard[] {
  const answers = sampleAnswers(events);
  return sampleDraws(events)
    .filter((d) => d.sprint === sprint && d.point === point && d.picked)
    .map((draw) => ({ draw, answer: answers.filter((a) => a.id === draw.id).at(-1) ?? null }));
}

/** 표본 카드의 버튼 글: `표본 SM3 RV7 · 그대로` · `표본 SM3 RV7 · <고칠 점>` */
export function parseSampleButton(text: string): { sample: string; review: string; answer: "keep" | "fix"; body: string } | null {
  const m = /^표본\s+(SM\d+)\s+(RV\d+)\s*·\s*([\s\S]+)$/.exec(text.trim());
  if (!m) return null;
  const body = m[3].trim();
  return { sample: m[1], review: m[2], answer: body === "그대로" ? "keep" : "fix", body };
}

/** 이 스프린트의 표본 고칠 점 피드백 (하네스가 버그로 분류함). N33이 다음 스프린트의 스토리에 함께 적는다 */
export function sampleFixes(events: LedgerEvent[], sprint: string): { feedback: string; sample: string; point: string; target: string }[] {
  const draws = new Map(sampleDraws(events).map((d) => [d.id, d]));
  return events.flatMap((e) => {
    if (e.type !== "feedback" || e.sprint !== sprint || !e.sample) return [];
    const d = draws.get(e.sample);
    return d ? [{ feedback: e.id, sample: e.sample, point: d.point, target: d.target }] : [];
  });
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const POINT_WORD: Record<string, string> = { N12: "N12 준비 확인", N29: "작업 완료 (머지)" };

/** 보고서 칸 「표본」: 표본 자리마다 비율 추이와 고친 비율 (조각 5 명세 「보고서에 더하는 것」) */
export function renderSampleReport(events: LedgerEvent[], nodes: NodeSet, config: Pick<Config, "sample">): string {
  const draws = sampleDraws(events);
  if (!draws.length) return "";
  const s = sampleSettings(config);
  const lines = ["## 표본 (조각 5)", "", "| 표본 자리 | 뽑기 | 뽑힘 (늘 뽑음) | 답함 | 고칠 점 | 고친 비율 | 지금 비율 | 비율이 바뀐 때 |", "|---|---|---|---|---|---|---|---|"];
  for (const [point] of samplePoints(nodes)) {
    const mine = draws.filter((d) => d.point === point);
    if (!mine.length) continue;
    const answers = sampleAnswers(events).filter((a) => a.point === point);
    const fixes = answers.filter((a) => a.answer === "fix").length;
    const h = sampleRateHistory(events, point, s);
    const picked = mine.filter((d) => d.picked);
    lines.push(
      `| ${POINT_WORD[point] ?? point} | ${mine.length} | ${picked.length} (${picked.filter((d) => d.forced).length}) | ${answers.length} | ${fixes} | ${answers.length ? pct(fixes / answers.length) : "-"} | ${pct(h.rate)} | ${h.steps.map((x) => `답 ${x.after}개 뒤 ${pct(x.from)} → ${pct(x.to)} (최근 ${SAMPLE_WINDOW}개 가운데 고침 ${x.fixes})`).join(", ") || "없음"} |`,
    );
  }
  lines.push("", "비율은 승인한 비율이 아니라 사람이 고친 비율로 바뀝니다. 기준 변경(스펙·디자인·기준값·횟수 제한·완성 조건)은 표본이 아니라 늘 사람 승인입니다.", "");
  return lines.join("\n");
}
