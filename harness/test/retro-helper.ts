// 시험 도우미: 회고 세션 각본 (조각 4 6단계, N41~N44).
// 노드가 맡은 칸까지 retro/<SP>.md를 쓴다. 근거는 원장에 있는 노드 실행 ID. N44의 개선 항목은 improvements(없으면 「- 없음」).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TurnRequest } from "../src/adapters.ts";
import { readEvents } from "../src/ledger.ts";

const RETRO_NODES = ["N41", "N42", "N43", "N44"];
const SECTIONS: Record<string, string[]> = {
  N41: ["잘된 점", "아쉬운 점"],
  N42: ["스펙과 화면 품질"],
  N43: ["테스트 지표"],
  N44: ["개선 항목"],
};

export const isRetro = (req: TurnRequest) => RETRO_NODES.includes(req.env.FOURDD_NODE) && !req.readOnly;

/** 회고 노드면 회고 파일을 쓰고 true. improvements: N44의 개선 항목 줄 (예: "[instruction] N24 지시문: … · 지표: first_pass_rate · 근거: NR3") */
export function writeRetroTurn(req: TurnRequest, opts: { improvements?: (evidence: string) => string[]; bad?: boolean } = {}): boolean {
  if (!isRetro(req)) return false;
  const node = req.env.FOURDD_NODE;
  const sprint = /· 스프린트 (SP\d+)/.exec(req.prompt)?.[1] ?? "SP1";
  const ev = readEvents(req.root).events.filter((e) => e.type === "node_start" && e.id !== req.env.FOURDD_NODE_RUN).map((e) => (e.type === "node_start" ? e.id : ""));
  const evidence = ev.at(-1) ?? "NR1";
  const file = join(req.root, "retro", `${sprint}.md`);
  mkdirSync(join(req.root, "retro"), { recursive: true });
  // 이 노드까지 맡은 칸을 처음부터 다시 쓴다 (앞 차례가 관문에 막혔으면 고쳐 씀)
  const upTo = RETRO_NODES.slice(0, RETRO_NODES.indexOf(node) + 1).flatMap((n) => SECTIONS[n]);
  let text = `# 회고 · ${sprint}\n`;
  for (const name of upTo) {
    const lines = name === "개선 항목" ? (opts.improvements?.(evidence) ?? ["없음"]) : [opts.bad ? "근거 없이 쓴 줄" : `기록에 근거한 줄 (${evidence})`];
    text += `\n## ${name}\n${lines.map((l) => `- ${l}`).join("\n")}\n`;
  }
  writeFileSync(file, text);
  return true;
}
