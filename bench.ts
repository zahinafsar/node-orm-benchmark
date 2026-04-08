import 'dotenv/config';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

const BASE = `http://localhost:${process.env.PORT || 3333}`;
const ITERATIONS = 1000;
const CONCURRENCY = 10;

async function runBatch(label: string, url: string, total: number, concurrency: number): Promise<number[]> {
	const timings: number[] = [];
	for (let i = 0; i < total; i += concurrency) {
		const batch = Math.min(concurrency, total - i);
		const results = await Promise.all(
			Array.from({ length: batch }, async () => {
				const start = performance.now();
				const res = await fetch(url);
				const json = await res.json();
				const elapsed = performance.now() - start;
				return { elapsed, serverMs: json.ms };
			})
		);
		for (const r of results) {
			timings.push(r.serverMs);
		}
		const pct = Math.round(((i + batch) / total) * 100);
		process.stdout.write(`\r${label} ${pct}%`);
	}
	process.stdout.write(`\r${label} done\n`);
	return timings;
}

function stats(timings: number[]) {
	const sorted = [...timings].sort((a, b) => a - b);
	const sum = sorted.reduce((a, b) => a + b, 0);
	return {
		avg: Math.round((sum / sorted.length) * 100) / 100,
		min: sorted[0],
		max: sorted[sorted.length - 1],
		p50: sorted[Math.floor(sorted.length * 0.5)],
		p95: sorted[Math.floor(sorted.length * 0.95)],
		p99: sorted[Math.floor(sorted.length * 0.99)],
	};
}

function fmt(n: number) { return n.toFixed(1); }

function row(label: string, s: ReturnType<typeof stats>) {
	return `| **${label}** | ${fmt(s.avg)} ms | ${fmt(s.p50)} ms | ${fmt(s.p95)} ms | ${fmt(s.p99)} ms | ${fmt(s.min)} ms | ${fmt(s.max)} ms |`;
}

async function main() {
	process.stdout.write('Warming up...');
	await fetch(`${BASE}/prisma`);
	await fetch(`${BASE}/supabase`);
	await fetch(`${BASE}/drizzle`);
	await fetch(`${BASE}/raw`);
	process.stdout.write(' done\n');

	const p = stats(await runBatch('Prisma', `${BASE}/prisma`, ITERATIONS, CONCURRENCY));
	const s = stats(await runBatch('Supabase', `${BASE}/supabase`, ITERATIONS, CONCURRENCY));
	const d = stats(await runBatch('Drizzle', `${BASE}/drizzle`, ITERATIONS, CONCURRENCY));
	const r = stats(await runBatch('Raw SQL', `${BASE}/raw`, ITERATIONS, CONCURRENCY));

	const results = [
		{ name: 'Prisma', stats: p },
		{ name: 'Supabase', stats: s },
		{ name: 'Drizzle', stats: d },
		{ name: 'Raw SQL', stats: r },
	].sort((a, b) => a.stats.avg - b.stats.avg);
	const fastest = results[0];
	const slowest = results[results.length - 1];
	const diff = slowest.stats.avg - fastest.stats.avg;
	const pct = ((diff / slowest.stats.avg) * 100).toFixed(1);

	const table = [
		`> ${ITERATIONS} iterations, concurrency ${CONCURRENCY}`,
		``,
		`| | Avg | P50 | P95 | P99 | Min | Max |`,
		`|---|---|---|---|---|---|---|`,
		...results.map(r => row(r.name, r.stats)),
		``,
		`**Winner: ${fastest.name}** (${diff.toFixed(1)} ms / ${pct}% faster than ${slowest.name})`,
	].join('\n');

	console.log(`\n${table}`);

	const readmePath = join(process.cwd(), 'README.md');
	if (existsSync(readmePath)) {
		const readme = readFileSync(readmePath, 'utf-8');
		const updated = readme.replace(
			/<!-- bench:start -->[\s\S]*?<!-- bench:end -->/,
			`<!-- bench:start -->\n${table}\n<!-- bench:end -->`
		);
		writeFileSync(readmePath, updated);
	}
}

main().catch(console.error);
