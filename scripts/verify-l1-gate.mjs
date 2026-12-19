import { spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const preCommit = readFileSync(join(repoRoot, ".githooks/pre-commit"), "utf8");
const verifyLcov = readFileSync(join(repoRoot, "scripts/verify-lcov.ts"), "utf8");
const gitleaksConfig = readFileSync(join(repoRoot, ".gitleaks.toml"), "utf8");
const lockfileContent = readFileSync(join(repoRoot, "bun.lock"), "utf8");
const marker = crypto.randomUUID();

function run(cmd, args, { cwd, env, capture = true, timeout = 90_000 } = {}) {
	return new Promise((resolvePromise, reject) => {
		const child = spawn(cmd, args, {
			cwd,
			env,
			detached: true,
			stdio: ["ignore", capture ? "pipe" : "inherit", capture ? "pipe" : "inherit"],
		});
		let output = "";
		child.stdout?.on("data", (chunk) => {
			output += chunk;
		});
		child.stderr?.on("data", (chunk) => {
			output += chunk;
		});
		const timer = setTimeout(() => {
			if (child.pid) {
				try {
					process.kill(-child.pid, "SIGKILL");
				} catch {
					// Process group may already have exited before timeout escalation.
				}
			}
			reject(new Error(`timed out: ${[cmd, ...args].join(" ")}`));
		}, timeout);
		const finish = (error) => {
			clearTimeout(timer);
			if (error) reject(error);
			else resolvePromise(output);
		};
		child.once("error", (error) => finish(error));
		child.once("close", (code, signal) => {
			if (code === 0 && !signal) finish(undefined);
			else finish(new Error(`${[cmd, ...args].join(" ")} failed (${code ?? signal})\n${output}`));
		});
	});
}

function git(repo, args, env) {
	return spawnSync("git", args, { cwd: repo, env, encoding: "utf8", stdio: captureOutput(env) });
}

function captureOutput(env) {
	return env.LIFE_VERIFY_CAPTURE === "1" ? "pipe" : "inherit";
}

async function gitAsync(repo, args, env) {
	return await run("git", args, { cwd: repo, env, capture: true });
}

async function waitUntil(check, timeoutMs = 5000) {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for condition");
		await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
	}
}

const source =
	"export function absolute(value: number) {\n\treturn value < 0 ? -value : value;\n}\n";
const tests =
	'import { expect, test } from "bun:test";\nimport { absolute } from "../../source";\n\ntest("boundaries", () => {\n\texpect(absolute(-1)).toBe(1);\n\texpect(absolute(0)).toBe(0);\n\texpect(absolute(1)).toBe(1);\n});\n';
const basePackageJson = `${JSON.stringify(
	{
		scripts: {
			typecheck: "bun check --no-script -p tsconfig.json",
		},
	},
	null,
	"\t",
)}\n`;
const baseBunfig = `[fmt]
useTabs = true
printWidth = 100

[lint]
maxWarnings = 0

[lint.rules]
"bun:test/no-focused-tests" = "error"
"bun:test/no-disabled-tests" = "error"

[test]
coverageSkipTestFiles = true
coverageReporter = ["text", "lcov"]
`;

function ensureNodeModulesLink(repo) {
	const linkPath = join(repo, "node_modules");
	try {
		lstatSync(linkPath);
	} catch {
		symlinkSync(join(repoRoot, "node_modules"), linkPath);
	}
}

function unlinkNodeModulesIfPresent(repo) {
	const linkPath = join(repo, "node_modules");
	try {
		if (lstatSync(linkPath).isSymbolicLink()) {
			unlinkSync(linkPath);
		}
	} catch {
		// Symlink may already be absent during cleanup.
	}
}

function writeFixtureFiles(repo) {
	mkdirSync(join(repo, "scripts"), { recursive: true });
	mkdirSync(join(repo, "tests/unit"), { recursive: true });
	mkdirSync(join(repo, "tests/worker"), { recursive: true });
	writeFileSync(join(repo, ".git/hooks/pre-commit"), preCommit);
	chmodSync(join(repo, ".git/hooks/pre-commit"), 0o755);
	writeFileSync(join(repo, "scripts/verify-lcov.ts"), verifyLcov);
	writeFileSync(join(repo, ".gitleaks.toml"), gitleaksConfig);
	writeFileSync(join(repo, "bunfig.toml"), baseBunfig);
	writeFileSync(join(repo, "package.json"), basePackageJson);
	writeFileSync(
		join(repo, "tsconfig.json"),
		`{
	"compilerOptions": {
		"strict": true,
		"noEmit": true,
		"skipLibCheck": true,
		"target": "ES2022",
		"module": "ESNext",
		"moduleResolution": "Bundler"
	},
	"files": ["source.ts"]
}
`,
	);
	writeFileSync(join(repo, "source.ts"), source);
	writeFileSync(join(repo, "tests/unit/sample.test.ts"), tests);
	writeFileSync(
		join(repo, "tests/worker/placeholder.test.ts"),
		'import { expect, test } from "bun:test";\n\ntest("ok", () => {\n\texpect(1).toBe(1);\n});\n',
	);
	writeFileSync(
		join(repo, "scripts/check-node-version.test.mjs"),
		'import { expect, test } from "bun:test";\n\ntest("ok", () => {\n\texpect(1).toBe(1);\n});\n',
	);
	writeFileSync(join(repo, "bun.lock"), lockfileContent);
	writeFileSync(join(repo, ".gitignore"), "node_modules/\ncoverage/\ntest-results/\n");
	ensureNodeModulesLink(repo);
}

function bootstrapEnv(root, home, tmp) {
	const env = {
		...process.env,
		HOME: home,
		TMPDIR: tmp,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: "/dev/null",
		LIFE_VERIFY_CAPTURE: "1",
		LIFE_TEST_STAGE_READY: join(root, "stage-ready"),
	};
	for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"]) {
		delete env[key];
	}
	return env;
}

async function createFixture({ verifyHook = true } = {}) {
	const root = mkdtempSync(join(tmpdir(), "life-l1-proof-"));
	const home = join(root, "home");
	const tmp = join(root, "tmp");
	const repo = join(root, "repo");
	mkdirSync(home);
	mkdirSync(tmp);
	mkdirSync(repo);
	writeFileSync(join(root, "run-id"), marker);
	const env = bootstrapEnv(root, home, tmp);
	git(repo, ["init", "-b", "main"], env);
	git(repo, ["config", "user.name", "Life L1 Fixture"], env);
	git(repo, ["config", "user.email", "l1-proof@example.test"], env);
	git(repo, ["config", "core.hooksPath", ".git/hooks"], env);
	writeFixtureFiles(repo);
	for (const path of [
		".gitignore",
		".gitleaks.toml",
		"bunfig.toml",
		"package.json",
		"tsconfig.json",
		"source.ts",
		"tests/unit/sample.test.ts",
		"tests/worker/placeholder.test.ts",
		"scripts/check-node-version.test.mjs",
		"scripts/verify-lcov.ts",
		"bun.lock",
	]) {
		git(repo, ["add", path], env);
	}
	const commitArgs = verifyHook
		? ["commit", "-m", "test: healthy seed"]
		: ["commit", "--no-verify", "-m", "test: healthy seed"];
	await gitAsync(repo, commitArgs, env);
	return { root, repo, env, tmp };
}

function cleanupFixture({ root, repo }) {
	unlinkNodeModulesIfPresent(repo);
	if (existsSync(join(root, "run-id")) && readFileSync(join(root, "run-id"), "utf8") === marker) {
		rmSync(root, { recursive: true, force: true });
		return root;
	}
	console.error(`拒绝清理：标记不一致 ${root}`);
	process.exitCode = 1;
	return null;
}

async function rejectCommit(repo, env, label, requiredOutput) {
	const before = (await gitAsync(repo, ["rev-parse", "HEAD"], env)).trim();
	let output;
	try {
		await gitAsync(repo, ["commit", "-m", `test: reject ${label}`], env);
		throw new Error(`Probe ${label} should have been rejected`);
	} catch (error) {
		output = String(error);
	}
	if (requiredOutput && !output.includes(requiredOutput)) {
		throw new Error(`Probe ${label} missing expected output (${requiredOutput}): ${output}`);
	}
	if ((await gitAsync(repo, ["rev-parse", "HEAD"], env)).trim() !== before) {
		throw new Error(`Probe ${label} advanced HEAD`);
	}
	await gitAsync(repo, ["reset", "--hard", "HEAD"], env);
	return `已证实拒绝：${label}`;
}

async function runWithPool(pool, taskFns) {
	const results = new Array(taskFns.length);
	const available = [...pool];
	let next = 0;

	async function worker() {
		while (next < taskFns.length) {
			const idx = next++;
			const fixture = available.shift();
			try {
				results[idx] = await taskFns[idx](fixture);
			} finally {
				ensureNodeModulesLink(fixture.repo);
				await gitAsync(fixture.repo, ["reset", "--hard", "HEAD"], fixture.env);
				available.push(fixture);
			}
		}
	}

	await Promise.all(Array.from({ length: Math.min(pool.length, taskFns.length) }, () => worker()));
	return results;
}

const fixtures = [];
try {
	const primary = await createFixture({ verifyHook: true });
	fixtures.push(primary);
	console.log("已证实：.githooks/pre-commit 健康输入提交成功");

	const extra = await Promise.all([
		createFixture({ verifyHook: false }),
		createFixture({ verifyHook: false }),
	]);
	fixtures.push(...extra);

	const tasks = [
		async ({ repo, env }) => {
			writeFileSync(join(repo, "tests/unit/sample.test.ts"), tests.replace("toBe(1)", "toBe(9)"));
			await gitAsync(repo, ["add", "tests/unit/sample.test.ts"], env);
			return rejectCommit(repo, env, "unit failure", "fail");
		},
		async ({ repo, env }) => {
			writeFileSync(join(repo, "source.ts"), `${source}debugger;\n`);
			await gitAsync(repo, ["add", "source.ts"], env);
			return rejectCommit(repo, env, "lint error", "debugger");
		},
		async ({ repo, env }) => {
			writeFileSync(join(repo, "source.ts"), `${source}export const invalid: string = 1;\n`);
			await gitAsync(repo, ["add", "source.ts"], env);
			return rejectCommit(repo, env, "type error", "TS2322");
		},
		async ({ repo, env }) => {
			writeFileSync(
				join(repo, "tests/unit/sample.test.ts"),
				tests.replace('test("boundaries"', 'test.only("boundaries"'),
			);
			await gitAsync(repo, ["add", "tests/unit/sample.test.ts"], env);
			return rejectCommit(repo, env, "focused test", "no-focused-tests");
		},
		async ({ repo, env }) => {
			writeFileSync(
				join(repo, "tests/unit/sample.test.ts"),
				tests.replace('test("boundaries"', 'test.skip("boundaries"'),
			);
			await gitAsync(repo, ["add", "tests/unit/sample.test.ts"], env);
			return rejectCommit(repo, env, "skipped suite", "no-disabled-tests");
		},
		async ({ repo, env }) => {
			writeFileSync(join(repo, "source.ts"), source.replace("-value", "value"));
			await gitAsync(repo, ["add", "source.ts"], env);
			writeFileSync(join(repo, "source.ts"), source);
			return rejectCommit(repo, env, "staged bug with unstaged fix", "fail");
		},
		async ({ repo, env }) => {
			writeFileSync(
				join(repo, "scripts/verify-lcov.ts"),
				'import { writeFileSync } from "node:fs";\nwriteFileSync(process.env.LIFE_TEST_STAGE_READY, String(process.pid));\nsetInterval(() => {}, 60_000);\n',
			);
			await gitAsync(repo, ["add", "scripts/verify-lcov.ts"], env);
			const child = spawn("sh", [join(repo, ".git/hooks/pre-commit")], {
				cwd: repo,
				env,
				stdio: "ignore",
				detached: true,
			});
			const exited = new Promise((resolvePromise) => {
				child.once("close", (code) => resolvePromise(code));
			});
			await waitUntil(() => existsSync(env.LIFE_TEST_STAGE_READY), 15_000);
			process.kill(-child.pid, "SIGTERM");
			const interruptStatus = await Promise.race([
				exited,
				new Promise((_, reject) =>
					setTimeout(() => reject(new Error("hook interrupt did not exit")), 12_000),
				),
			]);
			if (![143, 130, 129, 1].includes(interruptStatus ?? -1)) {
				throw new Error(`interrupt probe exited with ${interruptStatus}, expected 143/130/129/1`);
			}
			return "已证实拒绝：信号中断";
		},
		async ({ repo, env }) => {
			unlinkNodeModulesIfPresent(repo);
			try {
				return await rejectCommit(repo, env, "missing node_modules", "node_modules is required");
			} finally {
				ensureNodeModulesLink(repo);
			}
		},
	];

	const messages = await runWithPool(fixtures, tasks);
	for (const message of messages) {
		console.log(message);
	}
	console.log("L1 门禁负向与正向探针全部完成。");
} finally {
	for (const fixture of fixtures) {
		const cleaned = cleanupFixture(fixture);
		if (cleaned) {
			console.log(`已清理探针目录 ${cleaned}`);
		}
	}
}
