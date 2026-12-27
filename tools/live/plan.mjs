#!/usr/bin/env node
// План → матрица машин для GitHub Actions. Сиды одной строки плана делятся по perMachine на машину.
import fs from "node:fs";

const plan = JSON.parse(fs.readFileSync(new URL("./plan.json", import.meta.url), "utf8"));
const include = [];
// План принадлежит одной ветке: ветка, снятая с этой, не запустит чужую серию, пока не впишет себя в "branch".
const here = process.env.GITHUB_REF_NAME;
if (here && plan.branch !== here) plan.jobs = [];
for (const job of plan.jobs) {
  const per = job.perMachine || 2;
  const seeds = [...job.seeds];
  for (let k = 1; seeds.length; k += 1) {
    const part = seeds.splice(0, per);
    const args = Object.entries({ ...job.args, seeds: part.join(","), lanes: per, label: job.name }).map(([a, b]) => (b === true ? `--${a}` : `--${a} ${b}`)).join(" ");
    include.push({ name: `${job.name}-${k}`, args, ref: job.ref || "" });
  }
}
process.stdout.write(JSON.stringify({ include }));

