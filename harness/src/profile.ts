// 프로필 (조각 5 7단계, 하네스 설계 「작업 유형과 프로필」)
//
//   스토리마다 고른다(4dd story --profile lite|spike, 기본 full). 프로필은 그 기능의 스토리 이벤트(human story)에 남는다.
//   full: 작업 유형에 맞는 노드 전부 · lite: 화면 Figma 노드(N03W·N03F·N26F·N31F)를 건너뛰고 디자인 시스템 부품만,
//   스프린트 기능이 모두 lite면 회고는 N44만 · spike: Stage 0·1 없이 임시 폴더에서 N21~N25만 (spike.ts)
//   노드가 도는 프로필은 nodes.yaml의 profiles(없으면 full과 lite). 건너뛴 노드는 그다음 노드의 시작(node_start skipped)에 남긴다.

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { LedgerEvent } from "./ledger.ts";
import { nodeProfiles, type NodeSet, type Profile } from "./nodes.ts";

/** 기능의 프로필: 그 기능의 마지막 스토리(human story)에 적힌 것, 없으면 full. 피드백으로 다시 연 기능은 처음 프로필 그대로 */
export function featureProfile(events: LedgerEvent[], feature: string | null): Profile {
  if (!feature) return "full";
  const story = events.filter((e) => e.type === "human" && e.kind === "story" && e.feature === feature).at(-1);
  return (story?.type === "human" && story.profile) || "full";
}

/** 이 기능에서 이 노드를 프로필 때문에 건너뛰나 */
export function skippedByProfile(nodes: NodeSet, node: string, profile: Profile): boolean {
  const n = nodes.nodes[node];
  return !!n && !nodeProfiles(n).includes(profile);
}

/**
 * 스프린트에 한 번 도는 노드(Stage 3·4)가 이 스프린트에서 도나: 작업 유형이 맞고 프로필도 맞는 기능이 하나라도 있어야 한다
 * (N31F는 프레임이 있는 화면 기능, N41~N43은 lite가 아닌 기능이 있을 때만)
 */
export function sprintNodeRuns(nodes: NodeSet, node: string, features: { type: string; profile: Profile }[]): boolean {
  const n = nodes.nodes[node];
  if (!n) return false;
  return features.some((f) => n.applies_to.includes(f.type as never) && nodeProfiles(n).includes(f.profile));
}

/** 앞 노드(from)와 이제 돌 노드(to) 사이에서 프로필 때문에 건너뛴 노드 (파일 순서, 앞으로 갈 때만) */
export function profileSkipsBetween(nodes: NodeSet, from: string | null, to: string, skipped: (node: string) => boolean): string[] {
  if (!from) return [];
  const a = nodes.order.indexOf(from);
  const b = nodes.order.indexOf(to);
  if (a < 0 || b <= a + 1) return [];
  return nodes.order.slice(a + 1, b).filter((id) => !nodes.nodes[id].repeat && skipped(id));
}

/** lite 화면 기능이면 디자인 시스템이 있어야 받는다 (N00F를 통과했거나 design/tokens.json이 있음) */
export function hasDesignSystem(root: string, events: LedgerEvent[]): boolean {
  return existsSync(join(root, "design", "tokens.json")) || events.some((e) => e.type === "node_end" && e.node === "N00F" && e.result === "pass" && !e.part);
}

/** N22·N24·N25·N27 맥락에 붙는 lite 안내 */
export const LITE_NOTE =
  "### 프로필 lite\n이 기능은 lite 프로필입니다. 와이어프레임과 화면 프레임(Figma)을 그리지 않았고 화면 비교(N26F)도 하지 않습니다. 화면은 디자인 시스템 부품(mobile/ui, design/tokens.json)만 써서 만들고, 리뷰는 디자인 시스템 부품만 썼는지 봅니다.";

const pct = (x: number) => `${Math.round(x * 100)}%`;
const CHANNEL_WORD: Record<string, string> = { chat: "채팅", terminal: "터미널", page: "페이지 버튼", issue: "이슈" };

/** 보고서 칸 「프로필과 입력 통로」: 프로필별 스토리·작업·표시 가격, 통로별 스토리 수 (조각 5 명세 「보고서에 더하는 것」) */
export function renderProfileReport(events: LedgerEvent[], taskFeature: (task: string) => string | null): string {
  const stories = events.filter((e): e is Extract<LedgerEvent, { type: "human" }> => e.type === "human" && e.kind === "story");
  if (!stories.length) return "";
  const lines = ["## 프로필과 입력 통로 (조각 5)", "", "| 프로필 | 스토리 | 끝낸 작업 | 표시 가격 | 스파이크 결과 |", "|---|---|---|---|---|"];
  const done = events.filter((e) => e.type === "node_end" && e.task_done && e.task).map((e) => (e.type === "node_end" ? e.task! : ""));
  const cost = new Map<string, number>();
  for (const e of events) if (e.type === "node_end" && e.task && e.cost_usd) cost.set(e.task, (cost.get(e.task) ?? 0) + e.cost_usd);
  const spikes = events.filter((e): e is Extract<LedgerEvent, { type: "spike" }> => e.type === "spike");
  for (const p of ["full", "lite", "spike"] as const) {
    const mine = [...new Set(stories.filter((s) => (s.profile ?? "full") === p).map((s) => s.feature!))];
    if (!mine.length) continue;
    const tasks = p === "spike" ? [] : done.filter((t) => mine.includes(taskFeature(t) ?? ""));
    const usd = p === "spike" ? spikes.filter((s) => mine.includes(s.feature)).reduce((a, s) => a + (s.cost_usd ?? 0), 0) : tasks.reduce((a, t) => a + (cost.get(t) ?? 0), 0);
    const sp = p === "spike" ? spikes.filter((s) => mine.includes(s.feature)).map((s) => `${s.feature} ${s.result === "done" ? "끝까지" : "멈춤"}`).join(", ") || "아직" : "-";
    lines.push(`| ${p} | ${mine.length} | ${p === "spike" ? "-" : tasks.length} | ${usd ? `$${usd.toFixed(2)}` : "-"} | ${sp} |`);
  }
  const byChannel = new Map<string, number>();
  for (const s of stories) byChannel.set(s.channel ?? "chat", (byChannel.get(s.channel ?? "chat") ?? 0) + 1);
  lines.push("", "| 통로 | 스토리 | 비율 |", "|---|---|---|");
  for (const [c, n] of byChannel) lines.push(`| ${CHANNEL_WORD[c] ?? c} | ${n} | ${pct(n / stories.length)} |`);
  lines.push("");
  return lines.join("\n");
}
