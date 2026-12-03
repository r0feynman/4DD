// 조각 5 9단계: 두 프로젝트의 작업당 되돌림과 사람 개입을 견준 보고서 칸 (4dd report --compare).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { projectSide, renderProjectCompare } from "../src/compare.ts";
import { fixtureDir, initProject } from "../src/init.ts";
import { appendEvent, nextId, readEvents } from "../src/ledger.ts";
import { loadNodes } from "../src/nodes.ts";

const nodes = loadNodes();
const H = nodes.version;

/** 끝낸 작업 하나: 판단 노드 N27을 fails번 실패한 뒤 통과, 사람 개입 humans번 */
function task(root: string, agent: "claude" | "codex", id: string, fails: number, humans: number): void {
  appendEvent(root, H, { type: "run_start", run: nextId(readEvents(root).events, "RUN"), agent, feature: "login" });
  const end = (node: string, result: "pass" | "fail", done = false) => {
    const nr = nextId(readEvents(root).events, "NR");
    appendEvent(root, H, { type: "node_start", id: nr, node, task: id, session: null });
    appendEvent(root, H, { type: "node_end", id: nr, node, task: id, result, minutes: 0.1, ...(result === "fail" ? { cause: "code_bug" as const } : {}), ...(done ? { task_done: true } : {}) });
  };
  for (let i = 0; i < fails; i++) end("N27", "fail");
  end("N27", "pass");
  for (let i = 0; i < humans; i++) appendEvent(root, H, { type: "human", id: nextId(readEvents(root).events, "HU"), node: "N27", task: id, kind: "hint", by: "dev", text_hash: "abc" });
  end("N29", "pass", true);
}

const project = (name: string) => {
  const root = join(mkdtempSync(join(tmpdir(), "4dd-compare-")), name);
  initProject(root, { from: fixtureDir("login-reset"), install: false });
  return root;
};

describe("다른 프로젝트와 견줌 (조각 5 9단계)", () => {
  it("같은 도구끼리 작업당 되돌림과 사람 개입을 견주고, 줄지 않았으면 까닭 후보를 함께 보인다", () => {
    const a = project("first");
    task(a, "claude", "T1", 2, 1);
    task(a, "codex", "T2", 3, 1);
    const b = project("second");
    task(b, "claude", "T1", 0, 0);
    task(b, "codex", "T2", 4, 2);
    const text = renderProjectCompare(projectSide(a, nodes), projectSide(b, nodes));
    expect(text).toContain("## 다른 프로젝트와 견줌 (first → second)");
    expect(text).toContain("| claude | 1 | 1 | 2 → 0 | 1 → 0 |");
    expect(text).toContain("- claude: 작업당 되돌림 2 → 0, 사람 개입 1 → 0 · 줄었습니다");
    expect(text).toContain("- codex: 작업당 되돌림 3 → 4, 사람 개입 1 → 2 · 줄지 않았습니다");
    expect(text).toContain("### 까닭 후보 (기계가 센 것)");
    expect(text).toMatch(/개발자 개입: first 2번 \(HU\d+ N27 T1 hint; HU\d+ N27 T2 hint\)/);
  }, 120_000);
});
