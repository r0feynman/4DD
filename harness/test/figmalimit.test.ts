// Figma 하루 상한 (조각 6 8단계, 오너 결정 2026-12-05): 원장의 Figma 호출을 UTC 날짜와 미국 서부 날짜로 각각 세어 많은 쪽을 쓰고,
// 상한에 닿으면 Figma를 여는 노드를 시작하지 않으며(run), Claude 세션 안의 호출은 훅이 막는다.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.ts";
import { figmaCallBlocked, figmaCallsIn, figmaLimitStop, figmaNeed, figmaUsage, pacificDay } from "../src/figmalimit.ts";
import { runHook } from "../src/hooks.ts";
import { readEvents } from "../src/ledger.ts";
import { countFigmaCalls } from "../src/turn.ts";

const CONFIG = "work_type: backend\ncommands:\n  unit: npx vitest run\n  acceptance: npx vitest run\n";

/** 원장 줄을 그대로 쓴 프로젝트 폴더 */
function project(lines: Record<string, unknown>[], config = CONFIG): string {
  const root = mkdtempSync(join(tmpdir(), "4dd-figma-limit-"));
  mkdirSync(join(root, ".4dd"), { recursive: true });
  writeFileSync(join(root, ".4dd", "events.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + (lines.length ? "\n" : ""));
  writeFileSync(join(root, "4dd.config.yaml"), config);
  return root;
}
const end = (ts: string, id: string, node: string, read: number, write: number, part?: string) => ({ type: "node_end", ts, id, node, result: "pass", figma_calls: { read, write }, ...(part ? { part } : {}) });
const hook = (ts: string, run: string, result = "allowed") => ({ type: "hook_run", ts, id: `HR${Math.random().toString().slice(2, 8)}`, check: "figma", run, target: "mcp__figma-4dd__get_screenshot", result });

describe("원장에서 Figma 호출 세기", () => {
  it("node_end의 figma_calls를 세고, node_end가 없는 실행(중간에 꺼짐)의 훅 기록을 더한다. 막힌 호출과 깨진 줄은 뺀다", () => {
    const root = project([
      end("2026-12-04T10:00:00.000Z", "NR1", "N00F", 20, 7),
      hook("2026-12-04T10:00:00.000Z", "NR1"),
      hook("2026-12-04T11:00:00.000Z", "NR2"),
      hook("2026-12-04T11:00:01.000Z", "NR2"),
      hook("2026-12-04T11:00:02.000Z", "NR2", "blocked"),
    ]);
    writeFileSync(join(root, ".4dd", "events.jsonl"), "{깨진 줄\n", { flag: "a" });
    const calls = figmaCallsIn(join(root, ".4dd", "events.jsonl"));
    expect(calls.reduce((a, c) => a + c.calls, 0)).toBe(29);
  });

  it("UTC 날짜와 미국 서부 날짜로 각각 세어 많은 쪽을 쓴다", () => {
    // 12-04 20:00Z는 미국 서부로 12-04 12:00, 12-05 03:00Z는 미국 서부로 12-04 19:00
    const root = project([end("2026-12-04T20:00:00.000Z", "NR1", "N03F", 150, 0), end("2026-12-05T03:00:00.000Z", "NR2", "N03W", 40, 0)]);
    const now = new Date("2026-12-05T04:00:00.000Z");
    expect(pacificDay(now)).toBe("2026-12-04");
    const u = figmaUsage(root, undefined, now);
    expect(u).toMatchObject({ limit: 200, utc: 40, pacific: 190, used: 190, left: 10, utcDay: "2026-12-05", pacificDay: "2026-12-04", nextUtc: "2026-12-06T00:00:00.000Z", nextPacific: "2026-12-05T08:00:00.000Z" });
    // 미국 서부 날짜가 바뀐 뒤에는 UTC 쪽이 많다
    expect(figmaUsage(root, undefined, new Date("2026-12-05T09:00:00.000Z"))).toMatchObject({ utc: 40, pacific: 0, used: 40 });
  });

  it("같은 계정을 쓰는 다른 프로젝트(figma.count_with)의 원장도 함께 세고, 상한은 설정으로 바꾼다", () => {
    const other = project([end("2026-12-05T01:00:00.000Z", "NR1", "N03F", 100, 10)]);
    const root = project([end("2026-12-05T02:00:00.000Z", "NR1", "N00F", 30, 5)]);
    const now = new Date("2026-12-05T03:00:00.000Z");
    expect(figmaUsage(root, undefined, now).used).toBe(35);
    const config = parseConfig(`${CONFIG}figma:\n  daily_limit: 150\n  count_with: [${JSON.stringify(other)}]\n`);
    expect(figmaUsage(root, config, now)).toMatchObject({ limit: 150, used: 145, left: 5 });
  });
});

describe("Figma를 여는 노드를 시작해도 되는지", () => {
  const now = new Date("2026-12-05T03:00:00.000Z");

  it("상한에 닿았으면 막고, 남은 몫과 다시 세는 때를 알린다", () => {
    const root = project([end("2026-12-05T01:00:00.000Z", "NR1", "N03F", 190, 10)]);
    const why = figmaLimitStop(root, undefined, "N03W", null, now);
    expect(why).toContain("Figma 하루 상한에 닿았습니다. N03W을 시작하지 않고 멈춥니다");
    expect(why).toContain("UTC 2026-12-05 200번 · 미국 서부 2026-12-04 200번 / 상한 200번 (남은 몫 0번)");
    expect(why).toContain("figma.daily_limit");
  });

  it("상한 아래라도 이 노드가 지난 실행 한 번에 쓴 만큼 쓰면 넘을 때 막는다 (시안 차례는 그 부분의 기록으로)", () => {
    const root = project([end("2026-12-04T01:00:00.000Z", "NR1", "N00F", 20, 10, "drafts"), end("2026-12-05T01:00:00.000Z", "NR2", "N03F", 175, 0)]);
    expect(figmaNeed(root, undefined, "N00F", "drafts")).toBe(30);
    expect(figmaNeed(root, undefined, "N00F")).toBeNull();
    expect(figmaLimitStop(root, undefined, "N00F", "drafts", now)).toContain("N00F (시안 차례)이 지난 실행 한 번에 30번을 써, 지금 시작하면 하루 상한을 넘습니다");
    // 기록이 없는 노드는 상한에 닿기 전까지 시작한다
    expect(figmaLimitStop(root, undefined, "N00F", null, now)).toBeNull();
  });

  it("다음 날에는 다시 시작한다", () => {
    const root = project([end("2026-12-05T01:00:00.000Z", "NR1", "N03F", 200, 0)]);
    expect(figmaLimitStop(root, undefined, "N03F", null, now)).not.toBeNull();
    expect(figmaLimitStop(root, undefined, "N03F", null, new Date("2026-12-06T09:00:00.000Z"))).toBeNull();
  });
});

describe("훅이 세션 안의 Figma 호출을 막음", () => {
  it("상한에 닿으면 Figma 도구를 막고(종료 코드 2) 막힌 기록은 호출 수에 넣지 않는다", () => {
    const root = project([], `${CONFIG}figma:\n  daily_limit: 2\n`);
    const env = { FOURDD_ROOT: root, FOURDD_NODE: "N03F", FOURDD_NODE_RUN: "NR5", FOURDD_FEATURE: "login-screen" };
    const call = () => runHook("claude", { hook_event_name: "PreToolUse", tool_name: "mcp__figma-4dd__get_screenshot", tool_input: {} }, env);
    expect(call().exitCode).toBe(0);
    expect(call().exitCode).toBe(0);
    const blocked = call();
    expect(blocked.exitCode).toBe(2);
    expect(blocked.message).toContain("Figma 하루 상한에 닿아 이 호출을 막았습니다");
    const { events } = readEvents(root);
    expect(events.filter((e) => e.type === "hook_run").map((e) => (e.type === "hook_run" ? e.result : ""))).toEqual(["allowed", "allowed", "blocked"]);
    expect(countFigmaCalls(events, "NR5")).toEqual({ read: 2, write: 0 });
    expect(figmaCallBlocked(root, parseConfig(`${CONFIG}figma:\n  daily_limit: 3\n`))).toBeNull();
  });
});
