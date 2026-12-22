# real-world-benchmarks

Benchmark Rspack on standalone snapshots of GitLab, Kibana, and Grafana using their upstream production configurations.

## Run locally

Use Node.js 24, Corepack, npm, and Git. From a fresh checkout, run these commands.

```sh
npm run setup
npm run generate -- all ./output
npm run benchmark -- all 5
```

Repeat the last command to refresh `results/summary.md` and `results/summary.json`. Replace `all` with `gitlab`, `kibana`, or `grafana` to run one project.

## Run on GitHub Actions

Open **Actions → [Benchmark](.github/workflows/benchmark.yml) → Run workflow**. GitLab, Kibana, and Grafana run in parallel on separate `ubuntu-24.04` x64 runners. Each runner measures five builds by default. It starts a fresh process for each build and waits for it to exit before the next.

Each job uploads its own samples and report. If one project fails, the others continue. Once all three succeed, the **Benchmark table** job publishes the combined table in the run summary and uploads `benchmark-table` with all samples and reports.

For coding agents, see [SKILL.md](.agents/skills/rspack-bench-extract/SKILL.md).
