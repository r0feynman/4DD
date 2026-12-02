// 조각 4 3단계: 진행 요약 N2D (원장만으로, 토큰 없이)
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { fixtureDir, initProject } from "../src/init.ts";
import { appendEvent, nextId, readEvents } from "../src/ledger.ts";
import { loadNodes, nextNode } from "../src/nodes.ts";
import { buildProgress, localDay, poTaskName, progressDay, renderProgress, writeProgress } from "../src/progress.ts";
import { seedProduct } from "./product-seed.ts";

const nodes = loadNodes();
const H = nodes.version;

describe("진행 요약 (N2D)", () => {
  let root = "";
  const add = (e: Record<string, unknown>) => appendEvent(root, H, e as Parameters<typeof appendEvent>[2]);
  const run = () => nextId(readEvents(root).events, "NR");

  beforeAll(() => {
    root = join(mkdtempSync(join(tmpdir(), "4dd-progress-")), "proj");
    initProject(root, { from: fixtureDir("login-reset"), install: false });
    seedProduct(root);
  });

  it("N2D는 반복 노드라 노드 순서로 가지 않는다", () => {
    expect(nodes.nodes.N2D).toMatchObject({ actor: "harness", kind: "work", repeat: { on: ["run_end", "daily"] } });
    expect(nextNode(nodes, "N28", "backend")).toBe("N29");
    expect(nextNode(nodes, "N29", "backend")).toBe("N21");
  });

  it("끝낸 작업과 남은 작업, 막힌 곳(횟수 초과)을 노드 ID 없이 평범한 말로 적는다", () => {
    // T1을 끝내고, T2는 구현이 두 번 실패한 뒤 횟수 제한으로 사람을 기다린다 (로그인 기능의 작업은 이미 체크돼 있어 남은 작업은 없음)
    let id = run();
    add({ type: "node_start", id, node: "N21", task: null, session: null });
    add({ type: "node_end", id, node: "N21", task: "T1", result: "pass", minutes: 0 });
    id = run();
    add({ type: "node_start", id, node: "N24", task: "T1", session: "s1" });
    add({ type: "node_end", id, node: "N24", task: "T1", result: "pass", minutes: 3, cost_usd: 0.25, session: "s1" });
    id = run();
    add({ type: "node_end", id, node: "N29", task: "T1", result: "pass", task_done: true, minutes: 0 });
    id = run();
    add({ type: "node_end", id, node: "N21", task: "T2", result: "pass", minutes: 0 });
    for (let i = 0; i < 2; i++) {
      id = run();
      add({ type: "node_end", id, node: "N24", task: "T2", result: "fail", minutes: 2 });
    }
    add({ type: "classify", run: id, node: "N24", cause: "budget_exceeded", by: "harness", needs_human: true });

    const p = buildProgress(root, nodes);
    expect(p.today.map((d) => `${d.task}:${d.firstTry}`)).toEqual(["T1:true"]);
    expect(p.blocked).toEqual([{ kind: "budget", node: "N24", unit: "T2", text: "「연속 실패 수 세기와 10분 잠금, 423 응답」 작업: 여러 번 고쳐도 통과하지 못했습니다" }]);
    expect(p.po).toEqual([
      "오늘 작업 1개를 끝냈습니다: 「로그인 API: 아이디·비밀번호 확인, 200과 401 응답」. 전체 작업 3개 가운데 3개가 끝났습니다.",
      "「연속 실패 수 세기와 10분 잠금, 423 응답」 작업: 여러 번 고쳐도 통과하지 못했습니다.",
      "다음: 사람이 확인하면 이어 갑니다.",
    ]);
    expect(p.po.join(" ")).not.toMatch(/\bN\d\d\b|4dd /);
    expect(p).toMatchObject({ costUsd: 0.25, minutes: 7, humans: 0, product: { status: "approved", conditions: ["P1", "P2"] } });

    // 다음 날 아침에는 「오늘 끝낸 작업」이 비고 지금까지의 수를 적는다
    const tomorrow = new Date(Date.now() + 24 * 3600_000);
    expect(buildProgress(root, nodes, { now: tomorrow }).po[0]).toBe("오늘 끝낸 작업은 아직 없습니다 (지금까지 1개). 전체 작업 3개 가운데 3개가 끝났습니다.");
  });

  it("보류한 작업은 막힌 곳에 따로 적고, 파일에는 만든 날을 남겨 「하루 한 번」을 가른다", () => {
    add({ type: "human", id: nextId(readEvents(root).events, "HU"), node: "N24", task: "T2", kind: "hold", by: "dev" });
    const { file, text, progress } = writeProgress(root, nodes, { run: "RUN3", reason: "wait_human" });
    expect(file).toBe(".4dd/progress.md");
    expect(progress.blocked).toEqual([{ kind: "held", unit: "T2", text: "「연속 실패 수 세기와 10분 잠금, 423 응답」 작업은 보류했습니다" }]);
    expect(progress.po[1]).toBe("막힌 곳은 없습니다.");
    expect(progress.humans).toBe(1);
    expect(text).toMatch(/^# 진행 요약\n\n> 만든 날: \d{4}-\d{2}-\d{2} \d{2}:\d{2} · RUN3 사람을 기다려 멈춤\n\n## PO에게 전할 말\n- 오늘 작업 1개를/);
    expect(text).toContain("| 지금까지 | 비용 $0.25 · 에이전트 시간 7분 · 사람 개입 1번 |");
    expect(text).toContain("- T1 로그인 API: 아이디·비밀번호 확인, 200과 401 응답 (login) · 첫 차례에 통과");
    expect(readFileSync(join(root, file), "utf8")).toBe(text);
    expect(progressDay(root)).toBe(localDay(new Date()));
    expect(renderProgress({ ...progress, reason: null, run: "RUN4" })).toContain("RUN4 실행 중 (그날 처음 끝난 작업 뒤)");
  });

  it("PO 줄의 작업 이름은 「제목 — 설명」의 제목만, 코드 표시 없이 짧게 쓴다 (9단계 실제 실행에서 찾음)", () => {
    expect(poTaskName("로그인 성공 시 세션 토큰 발급 — `src/sessions.ts`의 `SessionStore.create`·`generateToken`")).toBe("로그인 성공 시 세션 토큰 발급");
    expect(poTaskName("로그아웃 `POST /api/logout` — `SessionStore.revoke`")).toBe("로그아웃 POST /api/logout");
    expect(poTaskName("로그인 API: 아이디·비밀번호 확인, 200과 401 응답")).toBe("로그인 API: 아이디·비밀번호 확인, 200과 401 응답");
    expect(poTaskName("가".repeat(50))).toBe(`${"가".repeat(39)}…`);
  });

  it("하네스 전에 끝난 옛 스프린트 파일(스프린트 ID 없음)은 이번 스프린트로 세지 않는다 (9단계 실제 실행에서 찾음)", () => {
    const fresh = join(mkdtempSync(join(tmpdir(), "4dd-progress-")), "proj");
    initProject(fresh, { from: fixtureDir("login-app"), install: false });
    seedProduct(fresh);
    const p = buildProgress(fresh, nodes);
    expect(p.po[0]).toBe("아직 끝낸 작업이 없습니다.");
    expect(p.backlog).toMatchObject({ total: 0, done: 0, left: [] });
  });
});
