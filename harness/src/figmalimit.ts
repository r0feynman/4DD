// Figma 하루 상한 (조각 6 8단계, 오너 결정 2026-12-05).
//
// 7단계 실제 실행에서 두 시험 프로젝트가 같은 Figma 계정으로 하루(UTC) 274번, 미국 서부 시각 하루로는 461번을 써
// 명세의 상한(하루 200번)을 넘겼는데 아무것도 멈추지 않았다. 그래서 하네스가 원장의 Figma 호출 수를 하루 단위로 세고,
// 상한에 닿았거나 이 노드가 지난번만큼 쓰면 넘을 때는 Figma를 여는 노드를 시작하지 않고 사람에게 알린다.
//
// - 하루: UTC 날짜와 미국 서부(America/Los_Angeles) 날짜로 각각 세어 많은 쪽을 쓴다 (둘 가운데 엄격한 쪽, 오너 결정).
// - 세는 것: node_end의 figma_calls(Claude는 훅이 센 것, Codex는 차례 출력에서 센 것)와, node_end가 없는 실행(중간에 꺼짐)의
//   훅 기록(hook_run figma). 막힌 호출은 세지 않는다.
// - 같은 계정을 쓰는 다른 프로젝트: 설정 figma.count_with에 적은 폴더의 원장도 함께 센다 (다른 하네스 판의 원장이어도
//   형식 검사 없이 이 두 가지만 읽는다).
// - 상한: 설정 figma.daily_limit (기본 200).

import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { Config } from "./config.ts";
import { DIR, EVENTS_FILE } from "./ledger.ts";

export const FIGMA_DAILY_LIMIT = 200;
const PACIFIC = "America/Los_Angeles";

export interface FigmaCall {
  ts: string;
  calls: number;
  node: string | null;
  part: string | null;
}

/** 원장 파일 하나에서 Figma 호출 기록을 읽는다 (형식 검사 없이, 깨진 줄은 건너뜀) */
export function figmaCallsIn(ledgerFile: string): FigmaCall[] {
  if (!existsSync(ledgerFile)) return [];
  const events: Record<string, unknown>[] = [];
  for (const line of readFileSync(ledgerFile, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line) as Record<string, unknown>);
    } catch {
      // 다른 하네스 판이 쓰다 만 줄
    }
  }
  const counted = new Set<string>();
  const out: FigmaCall[] = [];
  for (const e of events) {
    const f = e.figma_calls as { read?: number; write?: number } | undefined;
    if (e.type !== "node_end" || !f) continue;
    counted.add(String(e.id));
    const calls = (f.read ?? 0) + (f.write ?? 0);
    if (calls > 0) out.push({ ts: String(e.ts), calls, node: typeof e.node === "string" ? e.node : null, part: typeof e.part === "string" ? e.part : null });
  }
  for (const e of events) {
    if (e.type !== "hook_run" || e.check !== "figma" || e.result === "blocked") continue;
    if (e.run && counted.has(String(e.run))) continue;
    out.push({ ts: String(e.ts), calls: 1, node: null, part: null });
  }
  return out;
}

export function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function pacificDay(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: PACIFIC, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** 다음 UTC 자정 */
function nextUtcMidnight(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

/** 미국 서부 날짜가 바뀌는 다음 시각 (자정은 늘 정각이라 정각을 차례로 본다) */
function nextPacificMidnight(now: Date): Date {
  const today = pacificDay(now);
  const t = new Date(now);
  t.setUTCMinutes(0, 0, 0);
  for (let h = 1; h <= 26; h++) {
    const c = new Date(t.getTime() + h * 3_600_000);
    if (pacificDay(c) !== today) return c;
  }
  return new Date(now.getTime() + 86_400_000);
}

/** 이 프로젝트와 figma.count_with에 적은 프로젝트의 원장 파일 */
export function countedLedgers(root: string, config: Config | undefined): string[] {
  const dirs = [root, ...(config?.figma?.count_with ?? []).map((p) => (isAbsolute(p) ? p : resolve(root, p)))];
  return [...new Set(dirs.map((d) => join(d, DIR, EVENTS_FILE)))];
}

export interface FigmaUsage {
  limit: number;
  utc: number;
  pacific: number;
  /** 두 날짜 가운데 많은 쪽 */
  used: number;
  left: number;
  utcDay: string;
  pacificDay: string;
  nextUtc: string;
  nextPacific: string;
  ledgers: string[];
}

export function figmaUsage(root: string, config: Config | undefined, now = new Date()): FigmaUsage {
  const limit = config?.figma?.daily_limit ?? FIGMA_DAILY_LIMIT;
  const ledgers = countedLedgers(root, config);
  const u = utcDay(now);
  const p = pacificDay(now);
  let utc = 0;
  let pacific = 0;
  for (const file of ledgers) {
    for (const c of figmaCallsIn(file)) {
      const d = new Date(c.ts);
      if (Number.isNaN(d.getTime())) continue;
      if (utcDay(d) === u) utc += c.calls;
      if (pacificDay(d) === p) pacific += c.calls;
    }
  }
  const used = Math.max(utc, pacific);
  return { limit, utc, pacific, used, left: limit - used, utcDay: u, pacificDay: p, nextUtc: nextUtcMidnight(now).toISOString(), nextPacific: nextPacificMidnight(now).toISOString(), ledgers };
}

/** 이 노드(시안 차례면 그 부분)가 지난 실행 한 번에 쓴 가장 많은 Figma 호출 수. 기록이 없으면 null */
export function figmaNeed(root: string, config: Config | undefined, node: string, part: string | null = null): number | null {
  let need: number | null = null;
  for (const file of countedLedgers(root, config)) {
    for (const c of figmaCallsIn(file)) {
      if (c.node !== node || (part ?? null) !== (c.part ?? null)) continue;
      need = Math.max(need ?? 0, c.calls);
    }
  }
  return need;
}

export function usageLine(u: FigmaUsage): string {
  return `오늘 Figma 호출: UTC ${u.utcDay} ${u.utc}번 · 미국 서부 ${u.pacificDay} ${u.pacific}번 / 상한 ${u.limit}번 (남은 몫 ${Math.max(0, u.left)}번)`;
}

/**
 * Figma를 여는 노드를 시작해도 되는지. 막아야 하면 사람에게 보일 글을 돌려준다.
 * 상한에 닿았거나, 이 노드가 지난 실행만큼 쓰면 상한을 넘을 때 막는다.
 */
export function figmaLimitStop(root: string, config: Config | undefined, node: string, part: string | null = null, now = new Date()): string | null {
  const u = figmaUsage(root, config, now);
  const need = figmaNeed(root, config, node, part);
  const reached = u.used >= u.limit;
  if (!reached && (need === null || u.used + need <= u.limit)) return null;
  const label = part ? `${node} (${part === "drafts" ? "시안 차례" : part})` : node;
  const why = reached ? "Figma 하루 상한에 닿았습니다" : `${label}이 지난 실행 한 번에 ${need}번을 써, 지금 시작하면 하루 상한을 넘습니다`;
  return [
    `${why}. ${label}을 시작하지 않고 멈춥니다.`,
    usageLine(u),
    `UTC 날짜가 바뀌는 때(${u.nextUtc})와 미국 서부 날짜가 바뀌는 때(${u.nextPacific})에 다시 셉니다. 두 날짜 모두 남은 몫이 생기면 4dd run으로 이어 갑니다.`,
    `상한은 4dd.config.yaml의 figma.daily_limit(기본 ${FIGMA_DAILY_LIMIT}), 같은 계정을 쓰는 다른 프로젝트는 figma.count_with에 적습니다.`,
  ].join("\n");
}

/** 훅이 세션 안의 Figma 호출을 막을지 (상한에 닿았을 때만. 노드를 시작할 때의 몫 검사는 run이 함) */
export function figmaCallBlocked(root: string, config: Config | undefined, now = new Date()): string | null {
  const u = figmaUsage(root, config, now);
  if (u.used < u.limit) return null;
  return `Figma 하루 상한에 닿아 이 호출을 막았습니다. ${usageLine(u)}. 지금까지 한 것을 파일로 남기고 차례를 끝내 주세요`;
}
