// 조각 6 1단계: 디자인 레퍼런스의 자리 (디자인 원칙, 제품 목표의 브랜드 방향, design/references/, 4dd context, 원장 loaded)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { encode as encodeJpeg } from "jpeg-js";
import { PNG } from "pngjs";
import { beforeAll, describe, expect, it } from "vitest";
import { codexArgs, type Adapter, type TurnRequest, type TurnResult } from "../src/adapters.ts";
import { loadConfig } from "../src/config.ts";
import { buildContext } from "../src/context.ts";
import { BRAND_ID, RUBRIC_ID, chatImages, chatTranscript, imageExt, parseBrand, pathImages, PRINCIPLES_ID, RATIONALE_FILE, refFiles, sessionImage } from "../src/designref.ts";
import { git } from "../src/git.ts";
import { fixtureDir, initProject } from "../src/init.ts";
import { appendEvent, nextId, readEvents } from "../src/ledger.ts";
import { computeBaseline, writeBaseline } from "../src/lock.ts";
import { loadNodes } from "../src/nodes.ts";
import { buildReview, remoteVisibility, tellProduct } from "../src/po.ts";
import { checkProductSections } from "../src/product.ts";
import { runLoop } from "../src/run.ts";
import { loadState } from "../src/state.ts";
import { runSessionNode } from "../src/turn.ts";

const nodes = loadNodes();
const SCRIPT = { by: "script" as const, channel: "terminal" as const };
const ENV = {} as NodeJS.ProcessEnv;
const WORDS = "로그인하고 회원 가입하는 앱. 차분하고 믿음직하게, 초록색이면 좋겠어요. 첫 번째 사진처럼 큰 제목 하나와 아래에 붙은 버튼, 두 번째 사진의 카드 목록.";

const BRAND = [
  "- 느낌: 차분한, 믿음직한, 군더더기 없는",
  "- 주 색: 초록 계열",
  "- 글꼴 성격: 「알아서」",
  "- 좋은 화면 예 (주된 방향): design/references/ref1.png · 따라 할 점: 큰 제목 하나와 아래에 고정한 주요 버튼",
  "- 좋은 화면 예: design/references/ref2.png · 따라 할 점: 카드로 묶은 목록",
  "- 피할 것: 화려한 그라데이션",
].join("\n");

const PRODUCT = (brand: string) =>
  `# 제품 목표\n\n## 목표\n사용자가 회원 가입하고 로그인할 수 있다.\n\n## 완성 조건\n- P1 [요구사항] 사용자가 회원 가입하고 로그인할 수 있다\n\n## 이미 있는 요구사항\n- P1: R1, R2, R3, R4, R5, R6, R7, R8, R9\n\n## 브랜드 방향\n${brand}\n\n## 범위 밖\n- 없음\n\n## 물을 것\n- 없음\n`;

/** 단색 PNG (긴 변이 720보다 크면 하네스가 줄임) */
function png(width: number, height: number, rgb: [number, number, number]): Buffer {
  const p = new PNG({ width, height });
  for (let i = 0; i < width * height; i++) {
    p.data[i * 4] = rgb[0];
    p.data[i * 4 + 1] = rgb[1];
    p.data[i * 4 + 2] = rgb[2];
    p.data[i * 4 + 3] = 255;
  }
  return PNG.sync.write(p);
}

const CONFIG = `work_type: feature
profile: full
agent: claude
platforms: [android, web]
commands:
  unit: "true"
  acceptance: "true"
  run_files: "true"
  e2e:
    web:
      build: "true"
      run_files: "true"
locked: ["specs/**", "design/**", "4dd.config.yaml", ".4dd/**"]
`;

describe("브랜드 방향 칸 읽기 (조각 6)", () => {
  it("느낌·주 색·글꼴 성격·좋은 화면 예·피할 것을 읽는다", () => {
    const b = parseBrand(BRAND);
    expect(b.problems).toEqual([]);
    expect(b.feel).toEqual(["차분한", "믿음직한", "군더더기 없는"]);
    expect(b.color).toBe("초록 계열");
    expect(b.refs).toEqual([
      { target: "design/references/ref1.png", note: "큰 제목 하나와 아래에 고정한 주요 버튼", main: true, link: false },
      { target: "design/references/ref2.png", note: "카드로 묶은 목록", main: false, link: false },
    ]);
    expect(parseBrand("- 없음")).toMatchObject({ none: true, problems: [] });
    // 링크도 좋은 화면 예가 됨 (공개 원격이면 이미지를 커밋하지 않고 링크만)
    expect(parseBrand(`${BRAND}\n- 좋은 화면 예: https://example.com/screen/1 · 따라 할 점: 빈 화면의 안내`).refs.at(-1)).toMatchObject({ link: true });
  });

  it("빠진 줄, 네 단어 넘는 느낌, 따라 할 점 없는 예, 주된 방향이 하나가 아님, 6장 이상을 문제로 남긴다", () => {
    const problems = (body: string) => parseBrand(body).problems.join("\n");
    expect(problems("- 느낌: 차분한")).toMatch(/주 색이 없습니다[\s\S]*글꼴 성격이 없습니다[\s\S]*피할 것이 없습니다/);
    expect(problems(BRAND.replace("군더더기 없는", "군더더기 없는, 따뜻한"))).toMatch(/느낌은 세 단어까지/);
    expect(problems(BRAND.replace(" · 따라 할 점: 카드로 묶은 목록", ""))).toMatch(/따라 할 점 한 줄/);
    expect(problems(BRAND.replace("좋은 화면 예: design/references/ref2.png", "좋은 화면 예 (주된 방향): design/references/ref2.png"))).toMatch(/하나만 「주된 방향」/);
    expect(problems(BRAND.replace("design/references/ref2.png", "screens/ref2.png"))).toMatch(/design\/references\/의 파일이나 링크/);
    const six = [1, 2, 3, 4, 5, 6].map((n) => `- 좋은 화면 예${n === 1 ? " (주된 방향)" : ""}: design/references/r${n}.png · 따라 할 점: 점 ${n}`).join("\n");
    expect(problems(`- 느낌: 차분한\n- 주 색: 초록\n- 글꼴 성격: 고딕\n- 피할 것: 없음\n${six}`)).toMatch(/5장까지/);
    expect(problems(`${BRAND}\n- 분위기: 밝게`)).toMatch(/브랜드 방향에 없는 줄/);
  });
});

describe("레퍼런스 자리와 맥락 (조각 6 1단계, 각본 PO)", () => {
  let root = "";
  const put = (rel: string, data: string | Buffer) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), data);
  };
  /** PO 창구 대신: 좋은 화면 예를 넣고 잠금 기준을 새로 적어 커밋 (2단계에서 4dd 명령이 함) */
  const addRefs = () => {
    put("design/references/ref1.png", png(900, 2000, [30, 110, 80]));
    put("design/references/ref2.png", png(300, 600, [240, 240, 230]));
    writeBaseline(root, computeBaseline(root, loadConfig(root)));
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "좋은 화면 예 (시험)"], { FOURDD_ALLOW_LOCKED: "1" });
  };

  /** N00은 PO의 말과 좋은 화면 예로 브랜드 방향 칸을 쓴다 */
  function productAgent(): Adapter & { calls: TurnRequest[] } {
    const calls: TurnRequest[] = [];
    return {
      agent: "claude",
      calls,
      runTurn(req: TurnRequest): TurnResult {
        calls.push(req);
        if (req.sessionId === null) {
          const { events } = readEvents(req.root);
          appendEvent(req.root, nodes.version, { type: "hook_run", id: nextId(events, "HR"), hook: "claude.session_start", check: "session", run: req.env.FOURDD_NODE_RUN, result: "allowed" });
        }
        // 첫 차례는 화면이 있는 프로젝트인데 「- 없음」 → 관문 실패, 둘째 차례에 PO의 말로 씀
        writeFileSync(join(req.root, "specs/product.md"), PRODUCT(calls.length === 1 ? "- 없음" : BRAND));
        return { ok: true, sessionId: req.sessionId ?? "sess-N00", text: "끝", tokens: { input: 10, output: 5 }, costUsd: 0.01, minutes: 0.1, turns: 1, timedOut: false };
      },
    };
  }

  beforeAll(() => {
    root = join(mkdtempSync(join(tmpdir(), "4dd-designref-")), "proj");
    initProject(root, { from: fixtureDir("login-app"), install: false });
    put("4dd.config.yaml", CONFIG);
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "설정 (시험)"], { FOURDD_ALLOW_LOCKED: "1" });
    writeBaseline(root, computeBaseline(root, loadConfig(root)));
    addRefs();
  });

  it("관문 product_sections: 화면이 있는 프로젝트는 브랜드 방향을 「- 없음」으로 둘 수 없고, 좋은 화면 예 파일이 있어야 함", () => {
    put("specs/product.md", PRODUCT("- 없음"));
    expect(checkProductSections(root)).toMatchObject({ ok: false, detail: expect.stringMatching(/화면이 있는 프로젝트라 브랜드 방향을 `- 없음`으로/) });
    put("specs/product.md", PRODUCT(BRAND.replace("ref2.png", "ref9.png")));
    expect(checkProductSections(root)).toMatchObject({ ok: false, detail: expect.stringMatching(/좋은 화면 예 파일이 없습니다: design\/references\/ref9.png/) });
    put("specs/product.md", PRODUCT(BRAND));
    expect(checkProductSections(root)).toMatchObject({ ok: true, detail: expect.stringMatching(/브랜드 방향 차분한, 믿음직한, 군더더기 없는 \(좋은 화면 예 2장\)/) });
    git(root, ["checkout", "--", "."]);
    git(root, ["clean", "-fdq", "specs"]);
  });

  it("각본 PO의 말로 N00이 브랜드 방향 칸을 쓴다: 맥락에 화면 여부와 PO가 준 좋은 화면 예(줄인 사본), loaded에 이미지 해시", () => {
    tellProduct(root, WORDS, SCRIPT, ENV);
    const agent = productAgent();
    const r = runLoop({ root, adapter: agent });
    expect(r.reason, r.message).toBe("wait_human");
    expect(loadState(root).state.waiting).toMatchObject({ node: "N00", reason: "review" });
    const ends = readEvents(root).events.filter((e) => e.type === "node_end" && e.node === "N00");
    expect(ends.map((e) => (e.type === "node_end" ? e.result : ""))).toEqual(["fail", "pass"]);
    const prompt = agent.calls[0].prompt;
    expect(prompt).toContain("### 이 프로젝트의 화면\n있음 (작업 유형 feature, 플랫폼 android, web). `## 브랜드 방향`은 `- 시안에서 고름` 한 줄입니다");
    expect(prompt).toContain("### PO가 준 좋은 화면 예 (design/references/)");
    expect(prompt).toMatch(/\.4dd\/shots\/refs\/[0-9a-f]{12}-720\.png` \(원본 design\/references\/ref1\.png을 줄인 사본\) · 브랜드 방향에 아직 없음/);
    expect(prompt).toContain("design/references/ref2.png) · 브랜드 방향에 아직 없음");
    expect(agent.calls[1].prompt).toMatch(/지난 관문 결과[\s\S]*화면이 있는 프로젝트라/);
    // 큰 이미지만 줄인다 (긴 변 720), 세션에 넘긴 이미지는 그 사본
    const reduced = agent.calls[0].images ?? [];
    expect(reduced).toHaveLength(2);
    expect(PNG.sync.read(readFileSync(reduced[0]))).toMatchObject({ width: 324, height: 720 });
    expect(reduced[1]).toBe(join(root, "design/references/ref2.png"));
    const last = ends.at(-1);
    const loaded = last?.type === "node_end" ? last.loaded : [];
    expect(loaded).toContainEqual({ kind: "file", id: "design/references/ref1.png", hash: sessionImage(root, "design/references/ref1.png").hash });
    expect(loaded.filter((l) => l.kind === "file").map((l) => l.id)).toEqual(["design/references/ref1.png", "design/references/ref2.png"]);
    // 줄인 사본은 git이 보지 않는 곳에
    expect(git(root, ["status", "--porcelain", "--untracked-files=all"])).not.toContain("shots");
  });

  it("제품 목표 검토 페이지에 브랜드 방향 카드와 좋은 화면 예가 보이고, 사진도 승인 해시에 든다 (4단계)", () => {
    const rv = buildReview(root, ENV);
    const html = readFileSync(join(root, rv.file), "utf8");
    expect(html).toContain('<section class="brand"><h2>브랜드 방향</h2>');
    expect(html).toContain('<span class="feel">차분한</span><span class="feel">믿음직한</span><span class="feel">군더더기 없는</span>');
    expect(html).toContain("<b>주 색</b><span>초록 계열</span>");
    expect(html).toMatch(/<figure class="ref main" data-card="REF1"[^>]*><span class="mainbadge">주된 방향<\/span><img src="data:image\/png;base64,/);
    expect(html).toContain("<b>따라 할 점</b> 카드로 묶은 목록");
    expect(html).toContain("사진은 앱을 그대로 베끼지 않고");
    const review = readEvents(root).events.find((e) => e.type === "review" && e.id === rv.id);
    expect(review && review.type === "review" ? review.files.map((f) => f.path) : []).toEqual(["design/references/ref1.png", "design/references/ref2.png", "specs/product.md"]);
  });

  it("N00F 맥락: 디자인 원칙, 브랜드 방향, 좋은 화면 예(주된 방향 먼저 표시), 근거 기록이 들어가고 loaded에 경로와 해시가 남는다", () => {
    const ctx = buildContext({ root, nodes, nodeId: "N00F", task: null, feature: "login-screen" });
    expect(ctx.prompt).toContain(`### 디자인 원칙 (하네스 공통, ${PRINCIPLES_ID})`);
    expect(ctx.prompt).toContain("1. 한 화면에 주요 행동은 하나입니다.");
    expect(ctx.prompt).toContain(`### 브랜드 방향 (${BRAND_ID}, PO가 승인한 제품 목표의 칸)\n제품 목표: 사용자가 회원 가입하고 로그인할 수 있다.\n- 느낌: 차분한`);
    expect(ctx.prompt).toContain("### 좋은 화면 예 (PO가 고른 앱 화면, 2장)");
    expect(ctx.prompt).toMatch(/- 주된 방향: `[^`]+-720\.png` \(원본 design\/references\/ref1\.png을 줄인 사본\) · 따라 할 점: 큰 제목 하나와 아래에 고정한 주요 버튼/);
    expect(ctx.prompt).toContain("로고, 그림, 아이콘 모양, 문구, 앱 이름, 색 조합 전체, 배치 치수를 그대로 옮기지 않습니다");
    expect(ctx.prompt).toContain(`${RATIONALE_FILE}이 아직 없습니다 (N00F가 디자인 시스템을 그리기 전에 씁니다)`);
    expect(ctx.images).toHaveLength(2);
    const ids = ctx.loaded.filter((l) => l.kind === "file").map((l) => l.id);
    expect(ids).toEqual([PRINCIPLES_ID, BRAND_ID, "design/references/ref1.png", "design/references/ref2.png"]);
    expect(ctx.loaded.every((l) => l.kind !== "file" || /^[0-9a-f]{12}$/.test(l.hash ?? ""))).toBe(true);
  });

  it("N03W는 이미지를 받지 않고 원칙·브랜드 방향·근거 기록만, N03F는 넷 다", () => {
    put(RATIONALE_FILE, "# 디자인 근거 기록\n\n## 주된 방향\n- ref1의 큰 제목\n");
    const w = buildContext({ root, nodes, nodeId: "N03W", task: null, feature: "login-screen" });
    expect(w.images).toEqual([]);
    expect(w.prompt).not.toContain("### 좋은 화면 예");
    expect(w.loaded.filter((l) => l.kind === "file").map((l) => l.id)).toEqual([PRINCIPLES_ID, BRAND_ID, RATIONALE_FILE]);
    const f = buildContext({ root, nodes, nodeId: "N03F", task: null, feature: "login-screen" });
    expect(f.prompt).toContain("### 디자인 근거 기록 (design/rationale.md, N00F가 씀)\n# 디자인 근거 기록");
    expect(f.loaded.filter((l) => l.kind === "file").map((l) => l.id)).toEqual([PRINCIPLES_ID, BRAND_ID, "design/references/ref1.png", "design/references/ref2.png", RATIONALE_FILE]);
    // 리뷰 세션도 같은 레퍼런스를 받는다 (따라 할 점과 모방은 좋은 화면 예를 보지 않고는 판정할 수 없음)
    const review = buildContext({ root, nodes, nodeId: "N03F", task: null, feature: "login-screen", instruction: "instructions/N03F.review.md", readOnly: true });
    expect(review.images).toHaveLength(2);
    // 리뷰는 루브릭도 받는다 (3단계)
    expect(review.loaded.filter((l) => l.kind === "file").map((l) => l.id)).toEqual([RUBRIC_ID, PRINCIPLES_ID, BRAND_ID, "design/references/ref1.png", "design/references/ref2.png", RATIONALE_FILE]);
    git(root, ["clean", "-fdq", "design"]);
  });

  it("디자인 노드 실행의 원장 node_end loaded에 레퍼런스의 경로와 해시가 한 번씩 남고, 어댑터는 이미지를 받는다", () => {
    const calls: TurnRequest[] = [];
    const adapter: Adapter = {
      agent: "claude",
      runTurn(req) {
        calls.push(req);
        if (req.sessionId === null) {
          const { events } = readEvents(req.root);
          appendEvent(req.root, nodes.version, { type: "hook_run", id: nextId(events, "HR"), hook: "claude.session_start", check: "session", run: req.env.FOURDD_NODE_RUN, result: "allowed" });
        }
        return { ok: true, sessionId: req.sessionId ?? "sess-design", text: "끝", minutes: 0.1, timedOut: false };
      },
    };
    const r = runSessionNode({ root, config: loadConfig(root), nodes, nodeId: "N00F", task: null, feature: "login-screen", adapter });
    expect(r.passed).toBe(false); // 디자인 시스템을 그리지 않았으니 관문 실패. loaded는 그래도 남는다
    expect(calls[0].images).toHaveLength(2);
    const end = readEvents(root).events.filter((e) => e.type === "node_end").at(-1);
    const files = end?.type === "node_end" ? end.loaded.filter((l) => l.kind === "file") : [];
    expect(files.map((l) => l.id)).toEqual([PRINCIPLES_ID, BRAND_ID, "design/references/ref1.png", "design/references/ref2.png"]);
    expect(existsSync(join(root, ".4dd/shots/refs"))).toBe(true);
  });

  it("Codex에는 이미지를 --image로 붙여 넘긴다 (표준 입력 「-」 앞에)", () => {
    const args = codexArgs({ root, prompt: "x", sessionId: null, env: {}, timeoutMs: 1000, images: ["/a/ref1.png", "/a/ref2.png"] }, null);
    expect(args.slice(0, 3)).toEqual(["exec", "--image=/a/ref1.png", "--image=/a/ref2.png"]);
    expect(args.at(-1)).toBe("-");
    const resumed = codexArgs({ root, prompt: "x", sessionId: "s1", env: {}, timeoutMs: 1000, images: ["/a/ref1.png"] }, null);
    expect(resumed.slice(0, 4)).toEqual(["exec", "resume", "s1", "--image=/a/ref1.png"]);
  });
});

describe("오너 입력 길: PO 창구가 채팅 사진을 좋은 화면 예로 넣음 (조각 6 2단계)", () => {
  let root = "";
  let dir = "";
  const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.ts");
  /** 작은 JPEG (직접 칠한 단색 20×40, jpeg-js로 만듦) */
  const JPEG = encodeJpeg({ width: 20, height: 40, data: Buffer.alloc(20 * 40 * 4, 120) }, 90).data;
  const userImage = (data: Buffer, media = "image/png") => ({ type: "image", source: { type: "base64", media_type: media, data: data.toString("base64") } });
  /** Claude Code 대화 기록 꼴: 사람이 붙인 사진 셋(두 메시지), 도구 결과 안의 이미지, 하위 에이전트의 사진 */
  const transcript = () =>
    [
      { type: "user", message: { role: "user", content: [{ type: "text", text: "예전 사진" }, userImage(png(10, 10, [0, 0, 0]))] } },
      { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "네" }] } },
      { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [userImage(png(5, 5, [9, 9, 9]))] }] } },
      { type: "user", isSidechain: true, message: { role: "user", content: [userImage(png(6, 6, [8, 8, 8]))] } },
      { type: "user", message: { role: "user", content: [{ type: "text", text: "차분하게, 초록. 이 두 앱처럼" }, userImage(png(900, 2000, [20, 120, 90])), userImage(JPEG, "image/jpeg")] } },
      "깨진 줄 {",
    ]
      .map((x) => (typeof x === "string" ? x : JSON.stringify(x)))
      .join("\n");

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "4dd-photos-"));
    root = join(dir, "proj");
    initProject(root, { from: fixtureDir("login-app"), install: false });
    writeFileSync(join(dir, "chat.jsonl"), transcript());
  });

  it("대화 기록에서 사람이 붙인 사진만 끝에서 n장, 받은 순서대로 꺼내고 형식을 바이트로 가린다", () => {
    const two = chatImages(join(dir, "chat.jsonl"), 2);
    expect(two.map((i) => [i.from, imageExt(i.data)])).toEqual([
      ["채팅 사진 2", "png"],
      ["채팅 사진 3", "jpg"],
    ]);
    expect(chatImages(join(dir, "chat.jsonl"), 9)).toHaveLength(3);
    expect(imageExt(Buffer.from("RIFF0000WEBPVP8 "))).toBe("webp");
    expect(imageExt(Buffer.from("GIF89a"))).toBeNull();
    // 세션 ID로 대화 기록 파일을 찾는다 (~/.claude/projects/<폴더>/<ID>.jsonl)
    mkdirSync(join(dir, "home", ".claude", "projects", "-x-proj"), { recursive: true });
    writeFileSync(join(dir, "home", ".claude", "projects", "-x-proj", "abc-123.jsonl"), "");
    expect(chatTranscript({ HOME: join(dir, "home"), CLAUDE_CODE_SESSION_ID: "abc-123" })).toBe(join(dir, "home", ".claude", "projects", "-x-proj", "abc-123.jsonl"));
    expect(chatTranscript({ HOME: join(dir, "home") })).toBeNull();
  });

  it("4dd product --chat-photos: 사진을 design/references/에 넣어 커밋하고, 원장에 목록, N00 맥락에 받은 순서", () => {
    const r = spawnSync("node", [CLI, "product", WORDS, "--chat-photos", "2", "--transcript", join(dir, "chat.jsonl"), "--root", root, "--by", "script", "--channel", "terminal"], { encoding: "utf8", env: { ...process.env, FOURDD_NODE: "" } });
    expect(r.stderr).toBe("");
    expect(r.stdout).toMatch(/HU1 만들 서비스를 받았습니다. 좋은 화면 예 2장을 넣었습니다: design\/references\/ref1.png, design\/references\/ref2.jpg/);
    expect(existsSync(join(root, "design/references/ref1.png"))).toBe(true);
    // 잠긴 design/를 하네스가 커밋했고 기준 해시도 새로 적어, 아무것도 남지 않음
    expect(git(root, ["status", "--porcelain", "--", ":!.4dd/events.jsonl"]).trim()).toBe("");
    expect(git(root, ["log", "--format=%s", "-2"]).trim().split("\n")).toEqual(["N00: 제품 목표 (HU1)", "N00: 좋은 화면 예 2장 (PO 창구)"]);
    const hu = readEvents(root).events.find((e) => e.type === "human" && e.id === "HU1");
    expect(hu && hu.type === "human" ? hu.photos : []).toEqual([
      { path: "design/references/ref1.png", hash: sessionImage(root, "design/references/ref1.png").hash },
      { path: "design/references/ref2.jpg", hash: expect.stringMatching(/^[0-9a-f]{12}$/) },
    ]);
    const ctx = buildContext({ root, nodes, nodeId: "N00", task: null });
    expect(ctx.prompt).toContain("### PO가 이 말과 함께 준 사진 (받은 순서)\n1. design/references/ref1.png\n2. design/references/ref2.jpg");
    // 긴 변 720 아래인 JPEG는 줄이지 않고 원본을 넘긴다 (큰 JPEG는 PNG처럼 줄임, jpeg.test.ts)
    expect(ctx.images).toEqual([expect.stringMatching(/-720\.png$/), join(root, "design/references/ref2.jpg")]);
  });

  it("5장을 넘기면 받지 않고, --replace-photos면 바꾼다. 이미지가 아니면 받지 않는다", () => {
    const four = [1, 2, 3, 4].map((n) => ({ data: png(20, 40, [n, n, n]), from: `f${n}` }));
    expect(() => tellProduct(root, "사진 더", SCRIPT, ENV, { images: four })).toThrow(/5장까지입니다 \(이미 2장, 새로 4장\)/);
    expect(() => tellProduct(root, "사진", SCRIPT, ENV, { images: [{ data: Buffer.from("hello"), from: "note.txt" }] })).toThrow(/이미지가 아닙니다.*note.txt/);
    expect(tellProduct(root, "사진을 다시 골랐어요", SCRIPT, ENV, { images: four.slice(0, 3), replace: true })).toMatch(/좋은 화면 예 3장을 넣었습니다: design\/references\/ref1.png, design\/references\/ref2.png, design\/references\/ref3.png/);
    expect(refFiles(root)).toEqual(["design/references/ref1.png", "design/references/ref2.png", "design/references/ref3.png"]);
    expect(git(root, ["status", "--porcelain", "--", ":!.4dd/events.jsonl"]).trim()).toBe("");
  });

  it("프로젝트 원격이 공개(GitHub)면 사진을 넣지 않는다. 이 컴퓨터의 폴더 원격은 비공개로 본다", () => {
    const fakeGh = join(dir, "gh");
    writeFileSync(fakeGh, `#!/bin/sh\necho "$FAKE_VIS"\n`, { mode: 0o755 });
    git(root, ["remote", "add", "origin", "https://github.com/someone/app.git"]);
    const env = (vis: string) => ({ ...process.env, FOURDD_NODE: "", FOURDD_GH: fakeGh, FAKE_VIS: vis }) as NodeJS.ProcessEnv;
    expect(remoteVisibility(root, env("PRIVATE"))).toEqual({ visibility: "private" });
    expect(remoteVisibility(root, env("PUBLIC"))).toMatchObject({ visibility: "public", remote: "https://github.com/someone/app.git" });
    const one = [{ data: png(20, 40, [1, 2, 3]), from: "f" }];
    expect(() => tellProduct(root, "사진", SCRIPT, env("PUBLIC"), { images: one })).toThrow(/공개라 남의 앱 화면 이미지를 저장소에 둘 수 없습니다/);
    expect(() => tellProduct(root, "사진", SCRIPT, env(""), { images: one })).toThrow(/공개인지 확인하지 못했습니다/);
    git(root, ["remote", "set-url", "origin", join(dir, "bare.git")]);
    expect(remoteVisibility(root, env(""))).toEqual({ visibility: "private" });
    git(root, ["remote", "remove", "origin"]);
    expect(remoteVisibility(root, env(""))).toEqual({ visibility: "none" });
  });

  it("공유 폴더(--photos)는 폴더 안의 이미지를 이름 순으로", () => {
    const shared = join(dir, "shared");
    mkdirSync(shared);
    writeFileSync(join(shared, "b.png"), png(10, 20, [1, 1, 1]));
    writeFileSync(join(shared, "a.jpg"), JPEG);
    writeFileSync(join(shared, "memo.txt"), "x");
    expect(pathImages(shared).map((i) => i.from)).toEqual([join(shared, "a.jpg"), join(shared, "b.png")]);
    expect(pathImages(join(shared, "b.png"))).toHaveLength(1);
    expect(pathImages(join(shared, "없음"))).toEqual([]);
  });
});
