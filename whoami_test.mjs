/**
 * 当前活跃会话的模型供应商识别自测。
 *
 * 覆盖：
 *   1. 宿主优先读活 Agent 的会话级选择，其次读会话 modelSelection 投影；
 *   2. 会话尚无选择、读取失败或没有传入会话 ID 时回退默认模型；
 *   3. whoami 路由解析 sessionId 查询参数；
 *   4. 客户端从 dsh.sessions.current 读取当前会话 ID 并传给 whoami。
 *
 * 运行：node whoami_test.mjs
 */
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "lib/client.js"), "utf8");
const host = await import(pathToFileURL(join(here, "lib/index.js")).href);
const internals = host.__internals;

let passed = 0;
const failures = [];
function check(label, condition) {
	if (condition) passed += 1;
	else failures.push(label);
}
function eq(label, actual, expected) {
	const a = JSON.stringify(actual);
	const e = JSON.stringify(expected);
	check(label + " (got " + a + ", want " + e + ")", a === e);
}

const DEFAULT_SELECTION = { provider: "deepseek-account", model: "deepseek-flash" };
const SESSION_SELECTION = { provider: "zhipu", model: "glm-5.4", reasoningEffort: "high" };

function makeHostCtx(options = {}) {
	const calls = { projection: [] };
	const liveAgents = options.liveAgents || {};
	const ctx = {
		get(name) {
			if (name === "agentDefaultModel") {
				if (options.noDefault) return undefined;
				return { currentSelection: () => (options.defaultSelection === undefined ? DEFAULT_SELECTION : options.defaultSelection) };
			}
			if (name === "agents") {
				return {
					get(id) {
						if (!Object.prototype.hasOwnProperty.call(liveAgents, id)) return undefined;
						const agent = liveAgents[id];
						if (agent === "throw") return { model: { current() { throw new Error("live read failed"); } } };
						return { id: id, model: { current: () => agent } };
					}
				};
			}
			if (name === "sessionController") {
				if (options.noController) return undefined;
				return {
					async projections(request, signal) {
						calls.projection.push({ sessionId: request && request.sessionId, hasSignal: Boolean(signal) });
						if (options.projectionError) throw new Error("projection failed");
						if (typeof options.projection === "function") return options.projection(request);
						return options.projection === undefined ? null : options.projection;
					}
				};
			}
			return undefined;
		}
	};
	return { ctx, calls };
}

const projectionFor = (selection) => ({
	kind: "sequenced",
	asOfSeq: 12,
	values: {
		modelSelection: {
			next: selection,
			lastUsed: { provider: "deepseek-account", model: "deepseek-flash" }
		}
	}
});

// ---- 宿主：活 Agent 的会话级选择优先于默认模型 ----
{
	const { ctx, calls } = makeHostCtx({ liveAgents: { s1: SESSION_SELECTION }, projection: projectionFor({ provider: "other", model: "x" }) });
	const current = await internals.describeCurrentProvider(ctx, "s1");
	eq("活 Agent 会话选择覆盖默认模型", current, { provider: "zhipu", model: "glm-5.4", source: "session" });
	eq("活 Agent 命中时不再读投影", calls.projection.length, 0);
}

// ---- 宿主：没有活 Agent 时读会话 modelSelection 投影 ----
{
	const { ctx, calls } = makeHostCtx({ projection: projectionFor(SESSION_SELECTION) });
	const current = await internals.describeCurrentProvider(ctx, "s2");
	eq("已有会话的投影选择覆盖默认模型", current, { provider: "zhipu", model: "glm-5.4", source: "session" });
	eq("投影读取使用传入的会话 ID", calls.projection.map((row) => row.sessionId), ["s2"]);
	check("投影读取带取消信号", calls.projection[0] && calls.projection[0].hasSignal === true);
}

// ---- 宿主：next 为空时退回 lastUsed；两者都没有时才回退默认模型 ----
{
	const { ctx } = makeHostCtx({
		projection: { kind: "sequenced", asOfSeq: 1, values: { modelSelection: { next: null, lastUsed: { provider: "zhipu", model: "glm-5.4" } } } }
	});
	eq("投影 next 为空时读 lastUsed", await internals.describeCurrentProvider(ctx, "s3"), { provider: "zhipu", model: "glm-5.4", source: "session" });
}
{
	const { ctx } = makeHostCtx({
		projection: { kind: "sequenced", asOfSeq: 1, values: { modelSelection: { next: null, lastUsed: null } } }
	});
	eq("会话尚无模型选择时回退默认模型", await internals.describeCurrentProvider(ctx, "blank"), { provider: "deepseek-account", model: "deepseek-flash", source: "default" });
}

// ---- 宿主：未传 sessionId / 投影异常 / 活 Agent 读取异常都回退默认模型 ----
{
	const { ctx, calls } = makeHostCtx({ projection: projectionFor(SESSION_SELECTION) });
	eq("没有会话 ID 时直接回退默认模型", await internals.describeCurrentProvider(ctx, ""), { provider: "deepseek-account", model: "deepseek-flash", source: "default" });
	eq("没有会话 ID 时不读会话投影", calls.projection.length, 0);
}
{
	const { ctx } = makeHostCtx({ projectionError: true });
	eq("投影读取失败时回退默认模型", await internals.describeCurrentProvider(ctx, "s4"), { provider: "deepseek-account", model: "deepseek-flash", source: "default" });
}
{
	const { ctx } = makeHostCtx({ liveAgents: { bad: "throw" }, projection: projectionFor(SESSION_SELECTION) });
	eq("活 Agent 读取异常时继续读投影", await internals.describeCurrentProvider(ctx, "bad"), { provider: "zhipu", model: "glm-5.4", source: "session" });
}
{
	const { ctx } = makeHostCtx({ noDefault: true, noController: true });
	eq("所有来源都没有时返回 null", await internals.describeCurrentProvider(ctx, "s5"), null);
}

// ---- 宿主：请求 URL 中的 sessionId 解析 ----
eq("解析 query 中的会话 ID", internals.requestedSessionId({ url: "/plugins/dsh-balance-inquiry/whoami?sessionId=s%201" }), "s 1");
eq("没有 sessionId 时返回空串", internals.requestedSessionId({ url: "/plugins/dsh-balance-inquiry/whoami" }), "");
eq("畸形 URL 不会抛错", internals.requestedSessionId({ url: "http://[bad" }), "");

// ---- 宿主：whoami 路由确实把 sessionId 用于会话级读取 ----
{
	const { ctx } = makeHostCtx({ projection: projectionFor(SESSION_SELECTION) });
	const routes = new Map();
	ctx.webServer = {
		register(route) {
			routes.set(route.path, route.handler);
			return () => {};
		}
	};
	ctx.effect = (fn) => {
		const dispose = fn();
		if (typeof dispose === "function") dispose();
	};
	host.apply(ctx);
	const handler = routes.get("/plugins/dsh-balance-inquiry/whoami");
	let captured = null;
	const response = {
		writeHead() {},
		end(text) {
			captured = JSON.parse(String(text));
		}
	};
	await handler({ headers: { cookie: "dsh_session=1" }, url: "/plugins/dsh-balance-inquiry/whoami?sessionId=from-ui" }, response);
	eq("whoami 响应报告会话级来源", captured && captured.current, { provider: "zhipu", model: "glm-5.4", source: "session" });
}

// ---- 客户端：读取 dsh.sessions.current 并把会话 ID 传给 whoami ----
let storedSession = JSON.stringify({ sessionId: "sess-123" });
const fetchCalls = [];
let capturedModule = null;
const fakeReact = {
	createElement: () => null,
	useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
	useEffect: () => {},
	useSyncExternalStore: (subscribe, get) => get()
};
const sandboxWindow = {
	__ModuleLoader__: {
		load(definition) {
			capturedModule = definition.factory((name) => {
				if (name === "react") return fakeReact;
				throw new Error("unexpected require: " + name);
			});
		}
	},
	localStorage: {
		getItem(key) {
			// 让测试能通过 storedSession 模拟当前会话切换；其它键都返回空。
			return key === "dsh.sessions.current" ? storedSession : null;
		},
		setItem() {}
	},
	addEventListener() {},
	removeEventListener() {}
};
const fakeFetch = async (url) => {
	fetchCalls.push(String(url));
	return {
		ok: true,
		text: async () => JSON.stringify({ ok: true, current: { provider: "zhipu", model: "glm-5.4", source: "session" } })
	};
};
new Function("window", "document", "location", "fetch", source)(
	sandboxWindow,
	{ addEventListener() {}, removeEventListener() {} },
	{ href: "http://localhost/" },
	fakeFetch
);
const client = capturedModule.__internals;
eq("客户端读到当前会话 ID", client.currentSessionId(), "sess-123");
const first = await client.fetchCurrentProvider();
eq("whoami 请求携带当前会话 ID", new URL(fetchCalls[0]).searchParams.get("sessionId"), "sess-123");
eq("客户端返回宿主的会话级结果", first, { provider: "zhipu", model: "glm-5.4", source: "session" });

storedSession = JSON.stringify({ sessionId: "sess-999" });
await client.fetchCurrentProvider();
eq("当前会话切换后请求跟随新会话 ID", new URL(fetchCalls[1]).searchParams.get("sessionId"), "sess-999");

storedSession = "{bad json";
eq("畸形 localStorage 不会抛错", client.currentSessionId(), "");
await client.fetchCurrentProvider();
eq("读不到会话 ID 时不带 sessionId 参数", new URL(fetchCalls[2]).searchParams.has("sessionId"), false);

storedSession = JSON.stringify({ subagentAddress: { parent: "x" } });
eq("缺少 sessionId 字段时返回空串", client.currentSessionId(), "");

if (failures.length) {
	console.error("FAIL (" + failures.length + " 项未通过，共 " + (passed + failures.length) + " 项)：");
	for (const item of failures) console.error("  - " + item);
	process.exit(1);
}
console.log("PASS: " + passed + " 项当前会话识别断言全部通过");
