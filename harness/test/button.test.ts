// 조각 4 7단계: 검토 페이지의 승인 버튼과 댓글 (버튼 글은 아티팩트 댓글의 Claude에게 보내기로 창구 세션에 옴)
// 설정의 PO 한 사람만 승인하고, 다른 사람의 글은 의견(N04·N15·N00·N44)이나 이해관계자 피드백(N33)으로만 남는다 (각본 시험, 오너 결정)
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Adapter, TurnRequest, TurnResult } from "../src/adapters.ts";
import { loadConfig } from "../src/config.ts";
import { git } from "../src/git.ts";
import { fixtureDir, initProject } from "../src/init.ts";
import { appendEvent, nextId, readEvents } from "../src/ledger.ts";
import { computeBaseline, writeBaseline } from "../src/lock.ts";
import { loadNodes } from "../src/nodes.ts";
import { hashFiles } from "../src/plan.ts";
import { approveReview, buildReview, parseButtonText, recordFeedback, recordOpinion, rejectReview, tellStory } from "../src/po.ts";
import { decideNext } from "../src/route.ts";
import { runLoop } from "../src/run.ts";
import { loadState } from "../src/state.ts";
import { seedProduct } from "./product-seed.ts";
import { writeRetroTurn } from "./retro-helper.ts";
import { classifyAll, verifyAll } from "./verify-helper.ts";

const nodes = loadNodes();
const H = nodes.version;
const F = "password-reset";
const ENV = {} as NodeJS.ProcessEnv;
const PO = "김PO";

const SPEC = (questions: string) =>
  `# 요구사항 스펙: 비밀번호 재설정 (N02)\n\n## 목적\n링크로 새 비밀번호를 정한다.\n\n## 요구사항\n- R4 재설정을 요청하면 30분 동안 쓸 수 있는 링크를 만든다. (P2)\n\n## 범위 밖\n- 메일 발송 서버\n\n## 제약\n- 없음\n\n## 물을 것\n${questions}\n`;
const FEATURE = "# language: ko\n기능: 비밀번호 재설정\n\n  @S4 @R4\n  시나리오: 링크 만들기\n    만일 재설정을 요청하면\n    그러면 응답 상태는 202이다\n";

function project(prefix: string, install = false): string {
  const root = join(mkdtempSync(join(tmpdir(), prefix)), "proj");
  initProject(root, { from: fixtureDir("login-reset"), install });
  {
    // 오너가 설정에 PO 한 사람을 적는다 (잠긴 설정이라 사람이 일부러 커밋)
    appendFileSync(join(root, "4dd.config.yaml"), `\npo:\n  name: ${PO}\n`);
    writeBaseline(root, computeBaseline(root, loadConfig(root)));
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "PO 설정 (시험)"], { FOURDD_ALLOW_LOCKED: "1" });
  }
  seedProduct(root);
  return root;
}

it("버튼 글을 읽는다: 승인은 검토 ID와 해시 앞 8자, 고칠 점과 피드백은 그 뒤의 글", () => {
  expect(parseButtonText("승인 RV7 · 1a2b3c4d")).toEqual({ kind: "approve", review: "RV7", hash: "1a2b3c4d", body: "" });
  expect(parseButtonText("고칠 점 RV7 · 메일도 보내 주세요\n두 줄")).toEqual({ kind: "fix", review: "RV7", body: "메일도 보내 주세요\n두 줄" });
  expect(parseButtonText("피드백 RV9 · 의견 없음")).toEqual({ kind: "feedback", review: "RV9", body: "의견 없음" });
  expect(parseButtonText("승인합니다")).toBeNull();
  expect(parseButtonText("승인 RV7 · 1a2b")).toBeNull();
});

describe("검토 페이지(N04)의 버튼 답", () => {
  let root = "";
  const put = (rel: string, text: string) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  const waitN04 = () => {
    for (const [node, result] of [["N02", "pass"], ["N03", "pass"], ["N04", "wait"]] as const) {
      const id = nextId(readEvents(root).events, "NR");
      appendEvent(root, H, { type: "node_start", id, node, task: null, feature: F, session: null });
      appendEvent(root, H, { type: "node_end", id, node, task: null, feature: F, result, minutes: 0 });
    }
    appendEvent(root, H, { type: "await_human", node: "N04", task: null, feature: F, reason: "review" });
  };
  const commitAll = (msg: string) => {
    writeBaseline(root, computeBaseline(root, loadConfig(root)));
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", msg], { FOURDD_ALLOW_LOCKED: "1" });
  };
  const next = () => decideNext(readEvents(root).events, nodes, "backend", loadState(root).state);

  beforeAll(() => {
    root = project("4dd-button-");
    tellStory(root, F, "비밀번호를 잊으면 링크로 바꾸고 싶어요", { by: "po" }, ENV);
    put(`specs/${F}/spec.md`, SPEC("- 메일을 실제로 보내나요?"));
    put(`specs/${F}/${F}.feature`, FEATURE);
    commitAll("N02, N03 (시험)");
    waitN04();
  }, 120_000);

  it("PO가 아닌 사람이 누른 승인은 의견으로 남기고 거부한다. 기다림은 그대로다", () => {
    const rv = buildReview(root, ENV);
    const ok = `승인 ${rv.id} · ${rv.hash.slice(0, 8)}`;
    expect(() => approveReview(root, rv.id, ok, { channel: "page", who: "박이해", comment: "cm-1" }, ENV)).toThrow(/박이해님은 설정의 PO가 아니라 승인이나 되돌림을 받지 않습니다. 의견 HU\d+로 남겼습니다/);
    const op = readEvents(root).events.filter((e) => e.type === "human").at(-1);
    expect(op).toMatchObject({ kind: "opinion", node: "N04", feature: F, review: rv.id, channel: "page", comment: "cm-1" });
    expect(JSON.stringify(op)).not.toContain("박이해");
    expect(loadState(root).state).toMatchObject({ status: "waiting_human", waiting: { node: "N04", reason: "review" } });
    expect(next()).toEqual({ kind: "human", node: "N04", reason: "review" });
    // 같은 댓글은 두 번 옮기지 않고, 버튼 글의 해시가 이 페이지와 다르면 받지 않는다
    expect(() => approveReview(root, rv.id, ok, { channel: "page", who: PO, comment: "cm-1" }, ENV)).toThrow(/이미 옮긴 댓글입니다: cm-1/);
    expect(() => approveReview(root, rv.id, `승인 ${rv.id} · 00000000`, { channel: "page", who: PO, comment: "cm-2" }, ENV)).toThrow(/버튼을 누른 페이지/);
    expect(() => approveReview(root, rv.id, "좋아요", { channel: "page", who: PO, comment: "cm-3" }, ENV)).toThrow(/「승인 RV\d+ · [0-9a-f]{8}」 꼴/);
    expect(() => approveReview(root, rv.id, ok, { channel: "page", comment: "cm-4" }, ENV)).toThrow(/보낸 사람\(--who\)/);
    // 카드 댓글은 의견으로 남기고(누가, 어느 카드) 기다림을 바꾸지 않는다
    expect(recordOpinion(root, rv.id, "R4 문장이 길어요", { who: "박이해", on: "R4", comment: "cm-20" }, ENV)).toContain("의견으로 남겼습니다 (RV");
    expect(readEvents(root).events.filter((e) => e.type === "human").at(-1)).toMatchObject({ kind: "opinion", on: "R4", comment: "cm-20", channel: "page" });
    expect(() => recordOpinion(root, rv.id, "또", { who: "박이해", comment: "cm-20" }, ENV)).toThrow(/이미 옮긴 댓글/);
    expect(next()).toEqual({ kind: "human", node: "N04", reason: "review" });
  });

  it("PO가 보낸 「고칠 점」은 되돌림이 되고, 버튼 글에서 글만 PO의 말로 남는다", () => {
    const rv = buildReview(root, ENV);
    rejectReview(root, rv.id, `고칠 점 ${rv.id} · 메일은 실제로 보내요`, { channel: "page", who: PO, comment: "cm-5", cause: "spec_ambiguous" }, ENV);
    const h = readEvents(root).events.filter((e) => e.type === "human").at(-1);
    expect(h).toMatchObject({ kind: "reject", cause: "spec_ambiguous", channel: "page", comment: "cm-5", who: expect.any(String) });
    expect(readFileSync(join(root, `.4dd/human/${h?.type === "human" ? h.id : ""}.md`), "utf8").trim()).toBe("메일은 실제로 보내요");
    expect(next()).toEqual({ kind: "node", node: "N02" });
  });

  it("PO가 누른 승인(이름의 대소문자는 가리지 않음)은 채널 page로 남고 패킷을 남긴다. 설정에 PO가 없으면 버튼 답을 받지 않는다", () => {
    put(`specs/${F}/spec.md`, SPEC("- 없음"));
    commitAll("N02 다시 (시험)");
    waitN04();
    const rv = buildReview(root, ENV);
    const ok = `승인 ${rv.id} · ${rv.hash.slice(0, 8)}`;
    const config = readFileSync(join(root, "4dd.config.yaml"), "utf8");
    writeFileSync(join(root, "4dd.config.yaml"), config.replace(`po:\n  name: ${PO}\n`, ""));
    expect(() => approveReview(root, rv.id, ok, { channel: "page", who: PO, comment: "cm-6" }, ENV)).toThrow(/po\(PO 한 사람\)가 없어/);
    writeFileSync(join(root, "4dd.config.yaml"), config);
    expect(approveReview(root, rv.id, ok, { channel: "page", who: "김po", comment: "cm-6" }, ENV)).toContain("승인을 남겼습니다");
    const events = readEvents(root).events;
    expect(events.filter((e) => e.type === "human").at(-1)).toMatchObject({ kind: "approve", channel: "page", comment: "cm-6", review: rv.id });
    expect(events.filter((e) => e.type === "packet").at(-1)).toMatchObject({ boundary: "0-1", feature: F });
    // 검토 페이지: 버튼 칸과 카드 댓글 자리
    const html = readFileSync(join(root, rv.file), "utf8");
    expect(html).toContain(`data-ok="${ok}"`);
    expect(html).toContain('claude.use("comments")');
    expect(html).toContain("sendToClaude");
    expect(html).toContain('data-card="S4" id="card-S4" data-comment-target');
  });
});

describe("스프린트 리뷰(N33)의 버튼 답과 댓글", () => {
  let root = "";
  const agent: Adapter = {
    agent: "claude",
    runTurn(req: TurnRequest): TurnResult {
      if (req.sessionId === null) {
        const { events } = readEvents(req.root);
        appendEvent(req.root, H, { type: "hook_run", id: nextId(events, "HR"), hook: "claude.session_start", check: "session", run: req.env.FOURDD_NODE_RUN, result: "allowed" });
      }
      const node = req.env.FOURDD_NODE;
      const structured = node === "N32" ? verifyAll(req.prompt) : node === "N33" ? classifyAll(req.prompt) : undefined;
      writeRetroTurn(req);
      return { ok: true, sessionId: req.sessionId ?? `s-${node}`, text: "끝", ...(structured ? { structured } : {}), tokens: { input: 10, output: 5 }, costUsd: 0.01, minutes: 0.1, turns: 1, timedOut: false };
    },
  };

  beforeAll(() => {
    root = project("4dd-button33-", true);
    appendEvent(root, H, { type: "sprint", id: "SP1", action: "start", features: ["login"] });
    appendEvent(root, H, { type: "packet", id: nextId(readEvents(root).events, "PK"), boundary: "1-2", feature: "login", sprint: "SP1", files: hashFiles(root, ["specs/login/spec.md"]), refs: [], review: "RV0" });
    expect(runLoop({ root, adapter: agent }).reason).toBe("wait_human");
  }, 180_000);

  it("PO가 아닌 사람의 버튼 글과 카드 댓글은 이해관계자 피드백으로 남고 기다림을 풀지 않는다. PO의 「의견 없음」 버튼이 기다림을 푼다", () => {
    const rv = buildReview(root, ENV);
    const html = readFileSync(join(root, rv.file), "utf8");
    expect(html).toContain(`data-ok="피드백 ${rv.id} · 의견 없음" data-fix="피드백 ${rv.id} · "`);
    expect(recordFeedback(root, rv.id, `피드백 ${rv.id} · 글씨가 작아요`, { channel: "page", who: "박이해", comment: "cm-10" }, ENV)).toContain("이해관계자의 말을 남겼습니다");
    expect(recordFeedback(root, rv.id, "로그인 실패 문구가 딱딱해요", { channel: "page", by: "stakeholder", who: "최이해", on: "S2", comment: "cm-11" }, ENV)).toContain("이해관계자");
    expect(() => recordFeedback(root, rv.id, "또", { channel: "page", by: "stakeholder", who: "최이해", comment: "cm-11" }, ENV)).toThrow(/이미 옮긴 댓글/);
    expect(() => recordFeedback(root, rv.id, `피드백 ${rv.id} · 다 됐어요`, { channel: "page", who: "박이해", comment: "cm-12", fills: ["P2"] }, ENV)).toThrow(/설정의 PO가 아니라 완성 조건을/);
    expect(loadState(root).state.status).toBe("waiting_human");
    const fbs = readEvents(root).events.filter((e) => e.type === "feedback");
    expect(fbs.map((e) => (e.type === "feedback" ? `${e.by}:${e.channel}:${e.comment}:${e.on ?? "-"}` : ""))).toEqual(["stakeholder:page:cm-10:-", "stakeholder:page:cm-11:S2"]);
    expect(readFileSync(join(root, `.4dd/human/${fbs[0].type === "feedback" ? fbs[0].id : ""}.md`), "utf8").trim()).toBe("글씨가 작아요");
    expect(recordFeedback(root, rv.id, `피드백 ${rv.id} · 의견 없음`, { channel: "page", who: PO, comment: "cm-13" }, ENV)).toContain("PO의 답을 남겼습니다");
    expect(loadState(root).state).toMatchObject({ status: "idle", waiting: null });
    expect(readEvents(root).events.filter((e) => e.type === "feedback").at(-1)).toMatchObject({ by: "po", channel: "page", comment: "cm-13" });
  });
});
