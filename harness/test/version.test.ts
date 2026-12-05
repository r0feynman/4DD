// 조각 5 1단계: 하네스 버전 검사, learning 원장 이벤트, test_wrong 노드 정의, 보고서의 하네스 버전별·규칙 전후
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { renderLearningReport, ruleEffects, versionRows } from "../src/learn.ts";
import { appendEvent, readEvents, type LedgerEvent } from "../src/ledger.ts";
import { allowedCauses, claimableCauses, failRoute, loadNodes, NodesError, parseNodes } from "../src/nodes.ts";
import { checkRange, checkStaged, compareVersions, harnessRepo, judgeChange, parseVersion, versionedFiles } from "../src/version.ts";

const nodes = loadNodes();
const temps: string[] = [];
afterAll(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tempDir = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  temps.push(d);
  return d;
};

describe("하네스 버전 규칙 (조각 5)", () => {
  it("nodes.yaml에서 버전을 읽고 견준다", () => {
    expect(parseVersion("# 주석\nversion: 0.3.0\ndefaults: {}\n")).toBe("0.3.0");
    expect(parseVersion('version: "1.2.3"   # 하네스 버전\n')).toBe("1.2.3");
    expect(parseVersion("defaults: {}\n")).toBeNull();
    expect(compareVersions("0.3.0", "0.2.9")).toBeGreaterThan(0);
    expect(compareVersions("0.10.0", "0.9.0")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
  });

  it("하네스 파일은 nodes/, src/, skills/, learnings.yaml이고 시험·픽스처·README는 아니다", () => {
    const files = ["harness/src/run.ts", "harness/nodes/instructions/N24.md", "harness/skills/4dd-po/SKILL.md", "harness/learnings.yaml", "harness/test/run.test.ts", "harness/fixtures/login-app/src/app.ts", "harness/README.md", "docs/workflow.md"];
    expect(versionedFiles(files, "harness")).toEqual(["harness/src/run.ts", "harness/nodes/instructions/N24.md", "harness/skills/4dd-po/SKILL.md", "harness/learnings.yaml"]);
  });

  it("하네스 파일이 바뀌면 버전이 올라야 하고, 같거나 내려가면 막는다", () => {
    expect(judgeChange(["docs/a.md", "harness/test/x.test.ts"], "0.2.0", "0.2.0", "harness", "c").ok).toBe(true);
    const same = judgeChange(["harness/src/run.ts"], "0.2.0", "0.2.0", "harness", "c");
    expect(same.ok).toBe(false);
    expect(same.detail).toContain("version이 0.2.0 그대로");
    expect(same.detail).toContain("가운데 자리");
    expect(judgeChange(["harness/src/run.ts"], "0.3.0", "0.2.0", "harness", "c").detail).toContain("0.2.0로 내려감");
    expect(judgeChange(["harness/nodes/instructions/N24.md", "harness/nodes/nodes.yaml"], "0.3.0", "0.3.1", "harness", "c").ok).toBe(true);
  });

  it("git 저장소에서: pre-commit은 커밋할 변경을, CI는 가지의 커밋마다 본다", () => {
    const top = tempDir("4dd-version-");
    const g = (...args: string[]) => execFileSync("git", ["-C", top, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    const put = (rel: string, text: string) => {
      mkdirSync(dirname(join(top, rel)), { recursive: true });
      writeFileSync(join(top, rel), text);
    };
    g("init", "-q", "-b", "main");
    g("config", "user.email", "t@example.com");
    g("config", "user.name", "t");
    put("harness/nodes/nodes.yaml", "version: 0.2.0\n");
    put("harness/src/run.ts", "export const a = 1;\n");
    g("add", "-A");
    g("commit", "-q", "-m", "처음");
    const base = g("rev-parse", "HEAD");
    const repo = { top, sub: "harness" };

    // 버전을 올리지 않고 코드를 바꿈: pre-commit이 막음
    put("harness/src/run.ts", "export const a = 2;\n");
    g("add", "-A");
    const staged = checkStaged(repo);
    expect(staged.ok).toBe(false);
    expect(staged.detail).toContain("harness/src/run.ts");
    // 버전을 올리면 통과
    put("harness/nodes/nodes.yaml", "version: 0.3.0\n");
    g("add", "-A");
    expect(checkStaged(repo).ok).toBe(true);
    g("commit", "-q", "-m", "버전 올림");
    // 문서만 바꾼 커밋은 버전을 올리지 않아도 됨
    put("docs/a.md", "글\n");
    g("add", "-A");
    expect(checkStaged(repo).ok).toBe(true);
    g("commit", "-q", "-m", "문서");
    // 버전을 올리지 않은 하네스 커밋 (pre-commit을 거치지 않음): CI가 잡음
    put("harness/nodes/instructions/N24.md", "# N24\n");
    g("add", "-A");
    g("commit", "-q", "-m", "지시문만");
    const bad = g("rev-parse", "HEAD");
    const r = checkRange(base, "HEAD", repo);
    expect(r.ok).toBe(false);
    expect(r.bad).toEqual([bad]);
    expect(r.detail).toContain("버전을 올리지 않은 하네스 커밋 1개");
    // 새 가지의 첫 푸시(기준이 0): 끝 커밋 하나만 봄
    expect(checkRange("0000000000000000000000000000000000000000", "HEAD", repo).bad).toEqual([bad]);
    expect(checkRange(base, "HEAD~1", repo).ok).toBe(true);
  });
});

describe("다른 작업 폴더(worktree)의 pre-commit (2026-12-05 찾음)", () => {
  it("git이 훅에 GIT_DIR을 넘겨도 하네스 폴더의 저장소 최상위를 바르게 찾아 버전을 올리지 않은 변경을 막는다", () => {
    const top = tempDir("4dd-version-wt-");
    const g = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    const put = (root: string, rel: string, text: string) => {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), text);
    };
    g(top, "init", "-q", "-b", "main");
    g(top, "config", "user.email", "t@example.com");
    g(top, "config", "user.name", "t");
    put(top, "harness/nodes/nodes.yaml", "version: 0.2.0\n");
    put(top, "harness/src/run.ts", "export const a = 1;\n");
    g(top, "add", "-A");
    g(top, "commit", "-q", "-m", "처음");
    const wt = join(top, "..", `${top.split("/").pop()}-wt`);
    g(top, "worktree", "add", "-q", "--detach", wt, "HEAD");
    put(wt, "harness/src/run.ts", "export const a = 2;\n");
    g(wt, "add", "-A");
    const gitDir = g(wt, "rev-parse", "--absolute-git-dir");
    const prev = process.env.GIT_DIR;
    process.env.GIT_DIR = gitDir;
    try {
      const r = checkStaged(harnessRepo(join(wt, "harness")));
      expect(r.ok).toBe(false);
      expect(r.detail).toContain("harness/src/run.ts");
    } finally {
      if (prev === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = prev;
      rmSync(wt, { recursive: true, force: true });
    }
  });
});

describe("test_wrong: 작업 노드가 남기고 리뷰 세션이 확인하는 원인 (조각 5)", () => {
  it("N24는 test_wrong을 남길 수 있고, 리뷰 세션이 확인하면 N23으로 간다", () => {
    expect(claimableCauses(nodes, "N24")).toEqual([{ cause: "test_wrong", review: "instructions/N24.review.md", goto: "N23" }]);
    expect(failRoute(nodes, "N24", "test_wrong")).toEqual({ goto: "N23", reviewer: "instructions/N24.review.md" });
    // 분류 차례(판단 노드)에서 고르는 단어에는 들지 않는다
    expect(allowedCauses(nodes, "N24")).toEqual([]);
    expect(claimableCauses(nodes, "N23")).toEqual([]);
  });

  const dir = mkdtempSync(join(tmpdir(), "4dd-nodes5-"));
  temps.push(dir);
  mkdirSync(join(dir, "instructions"));
  writeFileSync(join(dir, "instructions", "N23.md"), "# N23\n");
  writeFileSync(join(dir, "instructions", "N24.md"), "# N24\n");
  writeFileSync(join(dir, "instructions", "N24.review.md"), "# 확인\n");
  const HEAD = "version: 0.3.0\ndefaults: {budget: 3, task_budget: 10, flaky_retries: 1, turn_timeout_min: 15}\n";
  const N23 = "N23:\n  name: 테스트\n  stage: 2\n  method: tdd\n  kind: work\n  actor: worker\n  instruction: instructions/N23.md\n  gate: {run: x, expect: fail}\n";
  const N24 = (onFail: string) => `N24:\n  name: 구현\n  stage: 2\n  method: tdd\n  kind: work\n  actor: worker\n  instruction: instructions/N24.md\n  gate: {run: x, expect: pass}\n  on_fail:\n${onFail}`;
  const problems = (yaml: string): string[] => {
    try {
      parseNodes(HEAD + yaml, dir);
      return [];
    } catch (e) {
      if (e instanceof NodesError) return e.problems;
      throw e;
    }
  };

  it("작업 노드의 on_fail은 리뷰 세션이 확인하는 원인만, 확인 지시문과 함께", () => {
    expect(problems(N23 + N24("    - when: test_wrong\n      goto: N23\n      confirm: reviewer\n      review: instructions/N24.review.md\n"))).toEqual([]);
    expect(problems(N23 + N24("    - when: code_bug\n      goto: N23\n"))[0]).toContain("작업 노드는 조건을 못 채우면 같은 노드를 다시 하므로 on_fail을 두지 않습니다");
    expect(problems(N23 + N24("    - when: test_wrong\n      goto: N23\n      confirm: reviewer\n"))).toContain("N24: confirm: reviewer에는 확인할 리뷰 세션의 지시문(review)이 있어야 합니다");
    expect(problems(N23 + N24("    - when: test_wrong\n      goto: N23\n      confirm: reviewer\n      review: instructions/없음.md\n"))).toContain("N24: 리뷰 지시문 파일이 없습니다 (instructions/없음.md)");
  });
});

describe("원장의 learning 이벤트와 보고서 (조각 5)", () => {
  const root = tempDir("4dd-learn-");
  const H = "0.2.0";
  const end = (id: string, node: string, task: string, result: "pass" | "fail", harness = H, extra: Partial<Extract<LedgerEvent, { type: "node_end" }>> = {}) =>
    appendEvent(root, harness, { type: "node_end", id, node, task, result, minutes: 1, ...extra });

  it("learning 이벤트를 쓰고, 틀린 판정은 받지 않는다", () => {
    appendEvent(root, H, { type: "learning", id: "L1", action: "triage", verdict: "rule", node: "N24", sprint: "SP1" });
    expect(() => appendEvent(root, H, { type: "learning", id: "L1", action: "trial", verdict: "excellent" as never })).toThrow(/verdict/);
    expect(() => appendEvent(root, H, { type: "learning", id: "X1", action: "triage" })).toThrow(/L숫자/);
    const ev = readEvents(root).events.at(-1);
    expect(ev).toMatchObject({ type: "learning", id: "L1", layer: "project" });
  });

  it("작업을 끝낸 하네스 버전으로 묶어 다섯 지표를 세고, 승격된 주의점의 전후를 본다", () => {
    // 0.2.0: T1은 N26에서 한 번 실패하고 끝남
    end("NR1", "N24", "T1", "pass");
    end("NR2", "N26", "T1", "fail", H, { cause: "code_bug" });
    end("NR3", "N26", "T1", "pass");
    end("NR4", "N29", "T1", "pass", H, { task_done: true });
    // N24에 주의점을 승격 (0.3.0)
    appendEvent(root, "0.3.0", { type: "learning", id: "L1", action: "promote", node: "N26", grade: "L1", sprint: "SP1" });
    // 0.3.0: T2는 첫 차례에 통과, 주의점을 넣음
    end("NR5", "N26", "T2", "pass", "0.3.0", { loaded: [{ kind: "learning", id: "L1" }] });
    end("NR6", "N29", "T2", "pass", "0.3.0", { task_done: true });
    const events = readEvents(root).events;
    const rows = versionRows(events, nodes);
    expect(rows.map((r) => [r.version, r.tasks, r.backtracksPerTask, r.firstPassRate])).toEqual([
      ["0.2.0", 1, 1, 0],
      ["0.3.0", 1, 0, 1],
    ]);
    const fx = ruleEffects(events);
    expect(fx).toHaveLength(1);
    expect(fx[0]).toMatchObject({ learning: "L1", node: "N26", before: { tasks: 1, firstPass: 0, fails: 1 }, after: { tasks: 1, firstPass: 1, fails: 0 }, loadedRuns: 1 });
    const text = renderLearningReport(events, nodes);
    expect(text).toContain("## 하네스 버전별 (조각 5)");
    expect(text).toContain("| 0.3.0 | 1 |");
    expect(text).toContain("| L1 | N26 | 프로젝트 |");
    expect(text).toContain("0% → 100%");
  });

  it("승격이 없으면 그렇다고 적는다", () => {
    expect(renderLearningReport([], nodes)).toContain("아직 승격된 주의점이 없습니다");
  });
});
