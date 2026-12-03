// 조각 5 2단계: N44의 후보 거르기 (규칙 · 스펙에 둘 것 · 한 번뿐)
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { applyRetroLearnings, checkTriage, describeLearnings, parseTriage, pendingCandidates, renderLearningFlow, retroLearningSection } from "../src/learn.ts";
import { readEvents } from "../src/ledger.ts";
import { loadNodes } from "../src/nodes.ts";
import { checkLearnings, readLearnings, type Learning } from "../src/retro.ts";

const nodes = loadNodes();
const temps: string[] = [];
afterAll(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));
let root = "";

const put = (rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const cand = (id: string, kind: string, change: string, evidence: string[], extra: Partial<Learning> = {}): Learning => ({
  id,
  scope: "project",
  kind,
  change,
  evidence,
  metric: "first_pass_rate",
  status: "candidate",
  harness: "0.3.0",
  verified_at: "2026-12-03",
  ...extra,
});
const SEED: Learning[] = [
  cand("L1", "instruction", "N04 지시문: 로그아웃한 상태에서 다시 로그아웃하면 로그인이 필요하다고 알려 주세요", ["RV2", "HU5"]),
  cand("L2", "instruction", "N24 지시문: tests/unit/e2e.test.ts:155가 기존 API와 다릅니다", ["NR134", "GR181", "HU13"]),
  cand("L3", "hook", "N23 diff_lock 훅: 막을 때 파일 경로를 보인다", ["HR74"], { sprint: "SP0" }),
  cand("L4", "instruction", "N22 지시문: 예전에 거른 후보", ["NR1"], { triage: "once", status: "retired" }),
];
const RETRO = (triage: string, improvements = "- 없음") =>
  `# 회고 SP1\n\n## 잘된 점\n- 없음\n\n## 아쉬운 점\n- 없음\n\n## 스펙과 화면 품질\n- 없음\n\n## 테스트 지표\n- 없음\n\n## 개선 항목\n${improvements}\n\n${triage}`;
const GOOD = [
  "## 거르기",
  "- L1 · 스펙에 둘 것 · 까닭: PO가 정한 동작이라 요구사항에 있어야 함",
  "- L2 · 규칙 · N24 · 줄: 테스트가 기존 API 응답 계약과 다르면 구현을 맞추지 말고 test_wrong을 남긴다 · 까닭: 기존 API를 쓰는 작업마다 생김",
  "- L3 · 규칙 · 까닭: 훅 변경이라 개발자가 고침",
].join("\n");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "4dd-triage-"));
  temps.push(root);
  put(".4dd/learnings.yaml", stringify(SEED));
});

describe("거르기 줄 읽기", () => {
  it("규칙(노드와 줄), 스펙에 둘 것, 한 번뿐, 올림, 없음", () => {
    const r = parseTriage(["- L2 · 규칙 · N24 · 줄: 한 줄 · 까닭: 일반적", "- L1 · 스펙에 둘 것 · 까닭: PO의 답", "- L5 · 한 번뿐 · 까닭: 그 작업에만", "- L6 · 규칙 · N27 · 줄: 다른 줄 · 까닭: 되풀이 · 올림"].join("\n"));
    expect(r.problems).toEqual([]);
    expect(r.lines).toEqual([
      { id: "L2", triage: "rule", node: "N24", line: "한 줄", why: "일반적", escalate: false },
      { id: "L1", triage: "spec", why: "PO의 답", escalate: false },
      { id: "L5", triage: "once", why: "그 작업에만", escalate: false },
      { id: "L6", triage: "rule", node: "N27", line: "다른 줄", why: "되풀이", escalate: true },
    ]);
    expect(parseTriage("- 없음").none).toBe(true);
    expect(parseTriage("- L1 규칙").problems[0]).toContain("꼴이 틀립니다");
    expect(parseTriage("- L1 · 규칙 · N24 · 까닭만").problems[0]).toContain("규칙인 지시문 후보는");
  });
});

describe("triage_complete 관문 (N44)", () => {
  it("N44의 관문에 들어 있다", () => {
    expect(nodes.nodes.N44.gate?.checks).toContain("triage_complete");
  });

  it("거를 후보마다 한 줄이면 통과한다 (이미 거른 후보는 묻지 않음)", () => {
    put("retro/SP1.md", RETRO(GOOD));
    expect(checkTriage(root, "SP1", nodes)).toEqual({ ok: true, detail: "거르기: 후보 3개 (규칙 2, 스펙에 둘 것 1, 한 번뿐 0)" });
  });

  it("빠진 후보, 노드와 줄이 없는 규칙, 지시문이 없는 노드, 없는 후보, 이미 거른 후보, 긴 줄을 막는다", () => {
    put("retro/SP1.md", RETRO("## 거르기\n- L1 · 스펙에 둘 것 · 까닭: PO의 답"));
    expect(checkTriage(root, "SP1", nodes).detail).toContain("거르지 않은 후보: L2 「N24 지시문: tests/unit/e2e.test.ts:155가 기존 API와 다릅니다」, L3");
    put("retro/SP1.md", RETRO(`## 거르기\n- L1 · 스펙에 둘 것 · 까닭: a\n- L2 · 규칙 · 까닭: b\n- L3 · 규칙 · 까닭: c\n- L4 · 한 번뿐 · 까닭: d\n- L9 · 한 번뿐 · 까닭: e`));
    const d = checkTriage(root, "SP1", nodes).detail;
    expect(d).toContain("L2: 규칙인 지시문 후보는 넣을 노드와 줄을 적습니다");
    expect(d).toContain("L4는 이미 거른 항목입니다 (한 번뿐)");
    expect(d).toContain("L9는 학습 항목에 없습니다");
    put("retro/SP1.md", RETRO(`## 거르기\n- L1 · 스펙에 둘 것 · 까닭: a\n- L2 · 규칙 · N21 · 줄: ${"가".repeat(201)} · 까닭: b\n- L3 · 규칙 · 까닭: c`));
    const d2 = checkTriage(root, "SP1", nodes).detail;
    expect(d2).toContain("N21는 지시문을 받는 노드가 아닙니다");
    expect(d2).toContain("줄이 200자를 넘습니다 (201자)");
  });

  it("거를 후보가 없으면 칸이 없어도 되고, 있는데 칸이 없으면 막는다", () => {
    put("retro/SP1.md", RETRO(""));
    expect(checkTriage(root, "SP1", nodes).detail).toContain("## 거르기 칸이 없습니다. 거를 후보 3개(L1, L2, L3)");
    put(".4dd/learnings.yaml", stringify([SEED[3]]));
    expect(checkTriage(root, "SP1", nodes)).toEqual({ ok: true, detail: "거르기: 거를 후보가 없습니다" });
  });

  it("[instruction] 개선 항목은 「<노드> 지시문: <한 줄>」 꼴이어야 한다", () => {
    put("retro/SP1.md", RETRO("## 거르기\n- 없음", "- [instruction] 시연 결과를 표로 정리한다 · 지표: first_pass_rate · 근거: NR1"));
    expect(checkLearnings(root, "SP1", []).detail).toContain("[instruction]은 「<노드> 지시문: <다음 스프린트부터 그 지시문 뒤에 그대로 넣을 한 줄>」 꼴로 씁니다");
  });
});

describe("N44를 통과한 뒤 하네스가 학습 항목에 적는다", () => {
  it("규칙인 지시문 후보는 시험 중, 하네스 변경은 후보 그대로, 스펙에 둘 것·한 번뿐은 퇴역. 개선 항목은 규칙으로 받음", () => {
    put(
      "retro/SP1.md",
      RETRO(
        GOOD,
        ["- [instruction] N32 지시문: 시연 결과를 요구사항마다 먼저 표로 정리한다 · 지표: first_pass_rate · 근거: NR3", "- [gate] N28 관문: 건너뛴 테스트를 센다 · 지표: test_flaky_per_task · 근거: GR4"].join("\n"),
      ),
    );
    const r = applyRetroLearnings(root, "0.4.0", "SP1", nodes);
    expect(r).toEqual({ added: ["L5", "L6"], trial: ["L2", "L5"], harness: ["L3", "L6"], retired: ["L1"] });
    const list = readLearnings(root);
    const by = (id: string) => list.find((l) => l.id === id)!;
    expect(by("L1")).toMatchObject({ status: "retired", triage: "spec", retired: { reason: "spec", sprint: "SP1" } });
    expect(by("L2")).toMatchObject({ status: "trial", triage: "rule", node: "N24", line: "테스트가 기존 API 응답 계약과 다르면 구현을 맞추지 말고 test_wrong을 남긴다", triage_sprint: "SP1" });
    expect(by("L3")).toMatchObject({ status: "candidate", triage: "rule" });
    expect(by("L5")).toMatchObject({ status: "trial", triage: "rule", node: "N32", line: "시연 결과를 요구사항마다 먼저 표로 정리한다", sprint: "SP1" });
    expect(by("L6")).toMatchObject({ status: "candidate", triage: "rule", kind: "gate" });
    const ev = readEvents(root).events.filter((e) => e.type === "learning");
    expect(ev.map((e) => (e.type === "learning" ? `${e.id} ${e.action} ${e.verdict ?? e.reason}` : ""))).toEqual(["L1 triage spec", "L1 retire spec", "L2 triage rule", "L3 triage rule", "L5 triage rule", "L6 triage rule"]);
    // 다시 거를 후보가 없다
    expect(pendingCandidates(readLearnings(root))).toEqual([]);
    // 학습 목록과 보고서
    const list2 = describeLearnings(root);
    expect(list2).toContain("| L2 | 시험 중 | 규칙 (SP1) | N24 · 테스트가 기존 API 응답 계약과 다르면");
    expect(list2).toContain("| L1 | 퇴역 (spec) | 스펙에 둘 것 (SP1)");
    const flow = renderLearningFlow(root);
    expect(flow).toContain("상태: 후보 0 · 시험 중 2 · 승격 0 · 퇴역 2");
    expect(flow).toContain("거르기: 규칙 4 · 스펙에 둘 것 1 · 한 번뿐 1");
    expect(flow).toContain("- L3 [hook] N23 diff_lock 훅");
    expect(flow).toContain("- L6 [gate] N28 관문");
  });

  it("회고 패킷의 학습 칸: 거를 후보(출처)와 지금 승격된 주의점", () => {
    put(".4dd/learnings.yaml", stringify([...SEED, cand("L7", "instruction", "N24 지시문: x", ["NR2"], { status: "promoted", triage: "rule", node: "N24", line: "설계의 응답 꼴을 먼저 읽는다" })]));
    const text = retroLearningSection(root).join("\n");
    expect(text).toContain("- L1 [instruction] 「N04 지시문: 로그아웃한 상태에서");
    expect(text).toContain("출처: PO가 검토 페이지에서 되돌린 말");
    expect(text).toContain("L2 [instruction]");
    expect(text).toContain("출처: 횟수 초과 때 사람이 준 힌트");
    expect(text).toContain("출처: SP0 회고의 개선 항목");
    expect(text).not.toContain("L4 [");
    expect(text).toContain("- N24 · L7: 설계의 응답 꼴을 먼저 읽는다");
  });
});
