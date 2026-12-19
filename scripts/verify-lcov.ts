import { existsSync, readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";

const SOURCE_GLOBS = [
	"src/models/**/*.ts",
	"src/services/**/*.ts",
	"src/viewmodels/**/*.ts",
	"worker/**/*.ts",
];
const EXCLUDE_GLOBS = ["**/index.ts", "**/*.d.ts", "**/types.ts"];
const MIN_LINES = 90;
const MIN_FUNCTIONS = 90;

const norm = (path: string) => path.split(sep).join("/").replace(/^\.\//, "");

function expand(baseDir: string, patterns: string[]): Set<string> {
	const files = new Set<string>();
	for (const pattern of patterns) {
		for (const match of new Bun.Glob(pattern).scanSync({ cwd: baseDir, onlyFiles: true })) {
			files.add(norm(match));
		}
	}
	return files;
}

const baseDir = resolve(".");
const lcovPath = resolve(baseDir, process.argv[2] ?? "coverage/lcov.info");
if (!existsSync(lcovPath)) {
	console.error(`LCOV gate: missing report at ${norm(relative(baseDir, lcovPath))}`);
	process.exit(1);
}

const records: { file: string; lf: number; lh: number; fnf: number; fnh: number }[] = [];
let current: (typeof records)[number] | null = null;
for (const raw of readFileSync(lcovPath, "utf8").split(/\r?\n/)) {
	const line = raw.trim();
	if (line.startsWith("SF:")) {
		current = { file: norm(line.slice(3)), lf: 0, lh: 0, fnf: 0, fnh: 0 };
	} else if (current && line.startsWith("LF:")) {
		current.lf = Number(line.slice(3)) || 0;
	} else if (current && line.startsWith("LH:")) {
		current.lh = Number(line.slice(3)) || 0;
	} else if (current && line.startsWith("FNF:")) {
		current.fnf = Number(line.slice(4)) || 0;
	} else if (current && line.startsWith("FNH:")) {
		current.fnh = Number(line.slice(4)) || 0;
	} else if (line === "end_of_record" && current) {
		records.push(current);
		current = null;
	}
}

if (!records.length) {
	console.error("LCOV gate: report contains zero file records");
	process.exit(1);
}

const totals = records.reduce(
	(acc, entry) => ({
		lf: acc.lf + entry.lf,
		lh: acc.lh + entry.lh,
		fnf: acc.fnf + entry.fnf,
		fnh: acc.fnh + entry.fnh,
	}),
	{ lf: 0, lh: 0, fnf: 0, fnh: 0 },
);
const linesPct = totals.lf ? (totals.lh / totals.lf) * 100 : 0;
const functionsPct = totals.fnf ? (totals.fnh / totals.fnf) * 100 : 0;

const covered = new Set(
	records.map((entry) => {
		const abs = resolve(baseDir, entry.file);
		const rel = norm(relative(baseDir, abs));
		return rel.startsWith("..") ? entry.file : rel;
	}),
);
const included = expand(baseDir, SOURCE_GLOBS);
const excluded = expand(baseDir, EXCLUDE_GLOBS);
const missing = [...included].sort().filter((file) => !excluded.has(file) && !covered.has(file));

const errors: string[] = [];
if (!totals.lf || linesPct < MIN_LINES) {
	errors.push(
		`Aggregate line coverage ${linesPct.toFixed(2)}% (${totals.lh}/${totals.lf}) < ${MIN_LINES}%`,
	);
}
if (!totals.fnf || functionsPct < MIN_FUNCTIONS) {
	errors.push(
		`Aggregate function coverage ${functionsPct.toFixed(2)}% (${totals.fnh}/${totals.fnf}) < ${MIN_FUNCTIONS}%`,
	);
}
if (missing.length) {
	errors.push(
		`Unimported source files missing from coverage (${missing.length}): ${missing.slice(0, 10).join(", ")}`,
	);
}

if (errors.length) {
	for (const error of errors) console.error(`LCOV gate: ${error}`);
	process.exit(1);
}
console.log(
	`LCOV gate passed: lines ${linesPct.toFixed(2)}% (${totals.lh}/${totals.lf}), functions ${functionsPct.toFixed(2)}% (${totals.fnh}/${totals.fnf}), unimported 0.`,
);
