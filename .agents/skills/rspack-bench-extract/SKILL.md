---
name: rspack-bench-extract
description: Extract standalone Rspack projects from GitLab, Kibana, or Grafana and run or verify their benchmarks.
---

Run commands from the repository root with Node.js 24, Corepack, npm, and Git. Default to all projects and three runs.

1. Check `git submodule status`. Run `npm run setup` for a fresh checkout. Update submodules only when requested.
2. Extract to a new directory with `npm run generate -- all ./output`. For one project, use its name and the requested destination, e.g. `npm run generate -- kibana ./output/kibana`. Reuse matching snapshots for repeat runs.
3. Verify all three snapshots with `npm run check-config -- ./output`. Keep the upstream production settings, GitLab page and style entries, all discovered Kibana browser targets including X-Pack, and Grafana's app, Swagger, and Boot compilers. Bundle third-party dependencies for Kibana and Grafana.
4. Run `npm run benchmark -- all 3` for the combined table or `node bench.mjs 3` inside a standalone snapshot. Report module counts, median compile and wall times, peak RSS, output and gzipped sizes, and any warnings.

If extraction fails, check the pinned upstream configuration and fix the adapter in `scripts/config/`. Regenerate the snapshot and rerun the checks.
