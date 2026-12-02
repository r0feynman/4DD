// 시험 도우미: N32 각본 리뷰 (조각 4 4단계).
// 맥락의 「판정할 요구사항」마다 판정을 돌려준다. 근거는 그 요구사항의 시나리오, fail에 든 요구사항만 「안 됨」.

export function verifyAll(prompt: string, fail: string[] = []): { verdicts: { req: string; verified: boolean; evidence: string[]; why: string }[] } {
  const start = prompt.indexOf("## 판정할 요구사항");
  const rest = start < 0 ? "" : prompt.slice(start);
  const end = rest.indexOf("\n## ", 3);
  const brief = end < 0 ? rest : rest.slice(0, end);
  const verdicts = brief
    .split("\n### ")
    .slice(1)
    .filter((block) => /^R\d+ /.test(block))
    .map((block) => {
      const req = /^(R\d+) /.exec(block)?.[1] ?? "?";
      const evidence = [...block.matchAll(/시나리오 (S\d+)/g)].map((m) => m[1]);
      const ok = !fail.includes(req) && evidence.length > 0;
      return { req, verified: ok, evidence: evidence.length ? evidence : ["시나리오 없음"], why: ok ? "시나리오가 요구사항의 동작을 확인하고 시연에서 통과했습니다." : "확인하는 시나리오가 없거나 시연에서 통과하지 못했습니다." };
    });
  return { verdicts };
}

// N33 각본 분류 (조각 4 5단계): 맥락의 「분류할 피드백」마다 항목을 돌려준다. plan에 없는 피드백은 의견으로.
export type ScriptItem = { feedback: string; part: string; kind: "new" | "screen" | "bug" | "opinion"; feature: string; type: "" | "mobile" | "web" | "backend"; refs: string[]; why: string };

export function classifyAll(prompt: string, plan: Record<string, Partial<ScriptItem>[]> = {}): { items: ScriptItem[] } {
  const start = prompt.indexOf("## 분류할 피드백");
  const rest = start < 0 ? "" : prompt.slice(start);
  const end = rest.indexOf("\n## ", 3);
  const brief = end < 0 ? rest : rest.slice(0, end);
  const ids = [...brief.matchAll(/^### (FB\d+) /gm)].map((m) => m[1]);
  const items = ids.flatMap((id) =>
    (plan[id] ?? [{}]).map((p) => ({ feedback: id, part: "", kind: "opinion" as const, feature: "", type: "" as const, refs: [], why: "고칠 것이 없는 말입니다.", ...p })),
  );
  return { items };
}
