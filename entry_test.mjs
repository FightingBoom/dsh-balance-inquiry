/**
 * 侧边栏额度明细与看板卡片渲染测试。
 *
 * 运行：node entry_test.mjs
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "lib/client.js"), "utf8");

const fakeReact = {
	createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat() }),
	useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
	useEffect: (fn) => fn(),
	useSyncExternalStore: (subscribe, get) => get()
};
const styleNodes = [];
const fakeDocument = {
	addEventListener: () => {},
	removeEventListener: () => {},
	querySelector: (selector) => (String(selector).includes("dsh-balance-inquiry") ? styleNodes[0] || null : null),
	createElement: (tag) => ({ tagName: tag, dataset: {}, textContent: "" }),
	head: {
		appendChild: (node) => styleNodes.push(node)
	}
};

let exported = null;
const loader = {
	load: (definition) => {
		exported = definition.factory((name) => {
			if (name === "react") return fakeReact;
			throw new Error("unexpected require: " + name);
		});
	}
};
new Function("window", "document", "location", source)(
	{ __ModuleLoader__: loader, localStorage: { getItem: () => null, setItem: () => {} }, addEventListener: () => {}, removeEventListener: () => {} },
	fakeDocument,
	{ href: "http://localhost/" }
);

const internals = exported.__internals;
const t = (key, params) => internals.format(internals.dictionaries.zh[key] ?? key, params);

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

function flatten(node, out = []) {
	if (node === null || node === undefined || node === false || typeof node === "string" || typeof node === "number") return out;
	if (Array.isArray(node)) {
		for (const item of node) flatten(item, out);
		return out;
	}
	if (typeof node === "object" && node.type) {
		out.push(node);
		for (const child of node.children || []) flatten(child, out);
	}
	return out;
}
function textOf(node) {
	const parts = [];
	const walk = (current) => {
		if (current === null || current === undefined || current === false) return;
		if (typeof current === "string" || typeof current === "number") {
			parts.push(String(current));
			return;
		}
		if (Array.isArray(current)) {
			current.forEach(walk);
			return;
		}
		(current.children || []).forEach(walk);
	};
	walk(node);
	return parts.join("");
}
function findByClass(tree, className) {
	return flatten(tree).filter((node) => String(node.props.className || "").split(/\s+/).includes(className));
}

const clock = (at) => {
	const date = new Date(at);
	return String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0");
};

const ts = new Date(2026, 11, 27, 21, 40, 0).getTime();
const zhipu = internals.normalizeAccount({
	id: "zhipu-payg",
	name: "智谱 GLM（按量）",
	kind: "api",
	provider: "custom",
	unit: "CNY",
	dshProviderIds: ["zhipu"]
});
const deepseek = internals.normalizeAccount({
	id: "deepseek-account-balance",
	name: "DeepSeek（账号余额）",
	kind: "api",
	provider: "custom",
	unit: "CNY",
	dshProviderIds: ["deepseek-account"]
});
const zhipuReading = {
	data: { success: true, data: [{ planName: "智谱 GLM（按量）", remaining: 79.1, total: 100, used: 20.9, unit: "CNY", isValid: true }] },
	at: ts,
	stale: false,
	error: ""
};
const deepseekReading = {
	data: { success: true, data: [{ planName: "DeepSeek（账号余额）", remaining: 77.03, total: null, used: null, unit: "CNY", isValid: true }] },
	at: ts,
	stale: false,
	error: ""
};

function makeState(overrides = {}) {
	return Object.assign(
		{
			settings: { autoQueryInterval: 5, timeoutSeconds: 10 },
			accounts: [zhipu, deepseek],
			results: { [zhipu.id]: zhipuReading, [deepseek.id]: deepseekReading },
			currentDshProviderId: "zhipu",
			phase: "ready",
			refreshing: false,
			updatedAt: ts
		},
		overrides
	);
}

let state = makeState();
const store = {
	getState: () => state,
	subscribe: () => () => {},
	getAccount: (id) => state.accounts.find((item) => item.id === id) || null,
	refresh: () => {},
	refreshAccount: () => {},
	updateAccount: () => {},
	removeAccount: () => {}
};
const components = internals.createComponents(store, t);
const renderEntry = () => components.QuotaEntry({ wide: true });

// ---- 方案 A：两行侧边栏 ----
state = makeState();
let tree = renderEntry();
let text = textOf(tree);
check("侧边栏显示当前套餐名", text.includes("智谱 GLM（按量）"));
check("侧边栏显示剩余额度", text.includes("剩余 79.10 ￥"));
check("侧边栏显示已用与总额", text.includes("已用 20.90 / 100.00"));
check("侧边栏显示剩余百分比", text.includes("剩余 79.1%"));
check("侧边栏显示刷新时间", text.includes(clock(ts) + " 更新"));
check("侧边栏有进度条", findByClass(tree, "dsh-balance-inquiry-entry-progress-fill").length === 1);
eq("侧边栏进度条宽度等于剩余比例", findByClass(tree, "dsh-balance-inquiry-entry-progress-fill")[0]?.props.style?.width, "79.1%");
check("侧边栏无障碍标签包含套餐与余额", String(tree.props["aria-label"]).includes("智谱 GLM（按量）") && String(tree.props["aria-label"]).includes("79.10 ￥"));
check("侧边栏 tooltip 包含额度明细", String(tree.props.title).includes("已用") && String(tree.props.title).includes("更新时间"));

// 当前供应商是智谱时，即使 DeepSeek 余额更低也不能串台。
check("当前供应商匹配优先于最低余额", !text.includes("DeepSeek"));

// ---- 只有剩余额度：用自动刷新说明填第二行左侧 ----
state = makeState({ currentDshProviderId: "deepseek-account" });
tree = renderEntry();
text = textOf(tree);
check("无已用/总额时仍显示当前套餐", text.includes("DeepSeek（账号余额）"));
check("无已用/总额时显示剩余额度", text.includes("剩余 77.03 ￥"));
check("无已用/总额时不伪造明细", !text.includes("已用") && !text.includes("总额"));
check("无已用/总额时显示自动刷新说明", text.includes("每 5 分钟自动刷新"));
check("无已用/总额时仍显示刷新时间", text.includes(clock(ts) + " 更新"));
eq("没有总额时不渲染进度条", findByClass(tree, "dsh-balance-inquiry-entry-progress-fill").length, 0);

state = makeState({ currentDshProviderId: "deepseek-account", settings: { autoQueryInterval: 0, timeoutSeconds: 10 } });
check("关闭自动刷新时如实显示", textOf(renderEntry()).includes("自动刷新已关闭"));

// ---- 过期与失败状态 ----
state = makeState({
	currentDshProviderId: "deepseek-account",
	results: {
		[zhipu.id]: zhipuReading,
		[deepseek.id]: { data: deepseekReading.data, at: ts, stale: true, error: "timeout" }
	}
});
tree = renderEntry();
text = textOf(tree);
check("过期读数标明上次成功时间", text.includes("上次成功 " + clock(ts)));
check("过期读数有提示样式", tree.props.className.includes("dsh-balance-inquiry-entry-warning"));
check("过期读数 tooltip 带失败原因", String(tree.props.title).includes("timeout"));

state = makeState({
	currentDshProviderId: "deepseek-account",
	results: {
		[zhipu.id]: zhipuReading,
		[deepseek.id]: { data: null, at: ts, stale: false, error: "HTTP 401" }
	}
});
tree = renderEntry();
text = textOf(tree);
check("失败时仍显示所属套餐", text.includes("DeepSeek（账号余额）"));
check("失败且无读数时显示占位金额", text.includes("剩余 --"));
check("失败且无读数时显示失败时间", text.includes(clock(ts) + " 查询失败"));
check("失败且无读数时显示错误样式", tree.props.className.includes("dsh-balance-inquiry-entry-error"));
check("失败时不显示其它套餐余额", !text.includes("79.10"));
check("失败原因保留在 tooltip", String(tree.props.title).includes("HTTP 401"));

// ---- 当前供应商已绑定但尚未查询：不能回退显示另一家额度 ----
state = makeState({
	currentDshProviderId: "deepseek-account",
	results: { [zhipu.id]: zhipuReading }
});
tree = renderEntry();
text = textOf(tree);
check("已绑定但无读数时显示该套餐名称", text.includes("DeepSeek（账号余额）"));
check("已绑定但无读数时显示尚未查询", text.includes("尚未查询"));
check("已绑定但无读数时不回退展示其它套餐", !text.includes("79.10"));
check("已绑定但无读数时无障碍标签不串台", !String(tree.props["aria-label"]).includes("79.10"));

// ---- 未匹配任何绑定：回退到剩余最少的套餐，并显示其名称 ----
state = makeState({ currentDshProviderId: "unbound-provider" });
tree = renderEntry();
text = textOf(tree);
check("回退时显示最紧急套餐的名称", text.includes("DeepSeek（账号余额）"));
check("回退时显示最紧急套餐的余额", text.includes("剩余 77.03 ￥"));
check("回退时不混入其它套餐金额", !text.includes("79.10"));

// ---- 收起侧栏模式保持图标，仅更新无障碍标签 ----
state = makeState();
const rail = components.QuotaEntry({ wide: false });
check("收起模式保留 rail 样式", rail.props.className.includes("dsh-balance-inquiry-entry-rail"));
check("收起模式无障碍标签带套餐、余额与时间", String(rail.props["aria-label"]).includes("智谱 GLM（按量）") && String(rail.props["aria-label"]).includes("79.10 ￥") && String(rail.props["aria-label"]).includes(clock(ts)));
eq("收起模式不渲染两行内容", findByClass(rail, "dsh-balance-inquiry-entry-main").length, 0);

// ---- 看板卡片同步展示明细 ----
const freshTs = Date.now();
state = makeState({
	results: {
		[zhipu.id]: Object.assign({}, zhipuReading, { at: freshTs }),
		[deepseek.id]: Object.assign({}, deepseekReading, { at: freshTs })
	}
});
components.QuotaEntry({ wide: true }).props.onClick();
let board = components.Board();
let boardText = textOf(board);
check("看板显示两个套餐", boardText.includes("智谱 GLM（按量）") && boardText.includes("DeepSeek（账号余额）"));
check("看板卡片显示已用与总额", boardText.includes("已用 20.90 / 100.00 ￥"));
check("看板卡片显示剩余百分比", boardText.includes("剩余 79.10%"));
check("看板卡片显示查询时间与相对时间", boardText.includes("上次查询：") && boardText.includes("刚刚"));
eq("看板只为有总额的套餐渲染进度条", findByClass(board, "dsh-balance-inquiry-progress-fill").length, 1);
eq("看板进度条宽度等于剩余比例", findByClass(board, "dsh-balance-inquiry-progress-fill")[0]?.props.style?.width, "79.1%");

// 看板：过期 + 错误原因
state = makeState({
	results: {
		[zhipu.id]: zhipuReading,
		[deepseek.id]: { data: deepseekReading.data, at: ts, stale: true, error: "timeout" }
	}
});
board = components.Board();
boardText = textOf(board);
check("看板标明上次成功与重试中", boardText.includes("上次成功：") && boardText.includes("重试中"));
check("看板展示失败原因", boardText.includes("timeout"));

// 关闭自动刷新后不会再自动重试，过期卡片不能说“重试中”。
state = makeState({
	settings: { autoQueryInterval: 0, timeoutSeconds: 10 },
	results: {
		[zhipu.id]: zhipuReading,
		[deepseek.id]: { data: deepseekReading.data, at: ts, stale: true, error: "timeout" }
	}
});
board = components.Board();
boardText = textOf(board);
check("关闭自动刷新时过期卡片如实说明", boardText.includes("自动刷新已关闭") && !boardText.includes("重试中"));

// 百分比档位不再渲染成「已用 20.90 / 100.00 %」。
state = makeState({
	results: {
		[zhipu.id]: {
			data: { success: true, data: [{ planName: "5 小时", remaining: 79.1, total: 100, used: 20.9, unit: "%", isValid: true }] },
			at: freshTs,
			stale: false,
			error: ""
		}
	}
});
board = components.Board();
boardText = textOf(board);
check("百分比档位明细格式统一", boardText.includes("已用 20.90% · 剩余 79.10%") && !boardText.includes("100.00 %"));

// 看板：彻底失败
state = makeState({
	results: {
		[zhipu.id]: zhipuReading,
		[deepseek.id]: { data: null, at: ts, stale: false, error: "HTTP 401" }
	}
});
board = components.Board();
boardText = textOf(board);
check("看板显示失败原因", boardText.includes("HTTP 401"));
check("看板失败套餐显示占位文案", boardText.includes("查询失败"));

// ---- 纯函数导出（供其它自测复用） ----
check("导出套餐选择函数", typeof internals.chooseEntryAccount === "function");
check("导出时间格式化函数", typeof internals.formatClockTime === "function");
if (typeof internals.formatClockTime === "function") eq("时间格式化为本地 HH:mm", internals.formatClockTime(ts), clock(ts));

// ---- 样式热更新：已存在的 style 标签要被刷新，而不是沿用过期的旧样式 ----
check("导出样式安装函数", typeof internals.installStyles === "function");
if (typeof internals.installStyles === "function") {
	internals.installStyles();
	check("首次安装样式表", styleNodes.length === 1 && styleNodes[0].textContent.includes(".dsh-balance-inquiry-entry-main"));
	styleNodes[0].textContent = "stale";
	internals.installStyles();
	check("样式表已存在时刷新为最新样式", styleNodes[0].textContent.includes(".dsh-balance-inquiry-entry-main") && styleNodes[0].textContent !== "stale");
	check("样式表不会重复插入", styleNodes.length === 1);
}

if (failures.length) {
	console.error("FAIL (" + failures.length + " 项未通过，共 " + (passed + failures.length) + " 项)：");
	for (const item of failures) console.error("  - " + item);
	process.exit(1);
}
console.log("PASS: " + passed + " 项额度明细断言全部通过");
