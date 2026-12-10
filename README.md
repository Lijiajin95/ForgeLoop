# ForgeLoop

English | [简体中文](README.zh-CN.md)

**An architecture governance plugin for AI-assisted development, built on DeepSeek Harness (DSH).**

ForgeLoop asks how teams can detect and control architectural erosion as AI agents deliver successive rounds of requirements, while allowing the architecture to evolve for documented business reasons. ForgeLoop itself is the first system under governance, and the experiments build on its existing native TypeScript plugin. [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)

> **Early development.** The repository already has deterministic architecture checks and dependency metrics. Cross-version erosion detection, a governance feedback loop, and a controlled experiment across successive changes are goals for this phase.

## Goals for this phase

1. **Establish a comparable architecture baseline.** Start with the existing layer, dependency direction, and cycle constraints. Bind the dependency graph and check results to code and rule revisions to identify new, resolved, and persistent violations in each round.
2. **Apply governance to a real change.** Give the DSH agent the relevant rules before implementation. Run deterministic checks on the candidate, block violations, and give the agent the relevant dependency and rule evidence to repair them. Independently rerun the architecture checks and functional tests on the repaired candidate. The project owner decides changes to rules or baselines and records the rationale, impact, and verification results.
3. **Measure the effect across successive changes.** All four groups run the same functional tests. Group A uses native DSH as the baseline. Group B adds a static architecture gate. Group C adds only ForgeLoop's upfront constraints. Group D runs the full loop with upfront constraints, a gate, targeted repair, and independent rechecks. Start each group at the same commit in an isolated copy. Hold the DSH and model versions, requirement sequence, and execution budget constant. Repeat the experiment and use the same independent checks to assess every group's candidates each round.

This phase calls for a real improvement to ForgeLoop and a reproducible experiment report. Evidence should cover a compliant change, a violation that is blocked and repaired, and an owner-approved change to the architecture. Track functional pass rates, new and remaining violations, how many rounds violations persist, repair success rates, elapsed time, token use, and human interventions. Use the results to test whether governance reduces erosion while sustaining functional delivery. Autonomous development, delivery, and operations remain the long-term vision.

## Built for DeepSeek Harness

DSH is the only persistent host. It provides sessions, model access, tools, UI integration, and process lifecycle services. ForgeLoop adds the software delivery workflow and its business records.

| Layer | Responsibility |
| --- | --- |
| DSH host | Sessions, models, tools, permissions, and plugin UI integration |
| ForgeLoop domain | Requirements, task plans, authorization, failure accounting, and delivery rules |
| ForgeLoop runtime | Durable coordination, Agent execution, workspaces, review, and formal test execution |
| Records and evidence | SQLite business records; files for diffs, logs, reports, and candidate artifacts |

The active implementation lives in [`packages/forgeloop`](packages/forgeloop). It uses TypeScript and Node's built-in SQLite support. ForgeLoop does not require a separate persistent backend.

The target design defines five identities: **Product Agent**, **Orchestrator Agent**, **Development Agent**, **Verification Agent**, and **Operations Agent**. The implementation now dispatches every role as a native DSH subagent under the task-source parent session (the business session, or a persisted root session for work with no originating session). The Orchestrator Agent only routes work: it reads a new requirement plus the existing development subagents and picks the child session to run it in (creating one when none fits). Each development subagent keeps a fixed workspace, is never deleted on its own, and leaves a summary tied to its parent/child session ids when a round ends; a requirement that targets a busy subagent waits for it instead of running in parallel. The Verification Agent runs independent verification and business review in one continuous child identity. These are in-process Agent sessions with runtime checks, not OS-level role isolation. See the library entries `architecture.layers` and `product.goals` for the distinction.

A first-version **Operations Agent** is also in place: registered resource checks, a periodic active monitor that samples host CPU, memory and load, process aggregates, HTTP latency, log tails, alert files and the last result of every check, a small catalog of recovery actions, a tool-free review and diagnosis session, recovery actions executed only with catalog or owner authorization and re-checked afterwards, one best-effort webhook alert per new event, and linked fix requirements when a diagnosis calls for permanent repair. Actions run in the host account with no OS isolation, nothing is collected until `ops.monitor` is enabled, and online incidents have not been exercised yet. See the library entry `ops.ops-agent`.

## Current implementation

The repository includes versioned requirements and task plans, development workspaces scoped to reusable native dev subagents, orchestrator subagent routing, candidate diffs, independent verification and business review, formal test execution, durable requests, and evidence records; pre-implementation review, independent diff review, and approval/acceptance are kept only for historical compatibility. DSH tools and a web board expose project information.

Some workflow operations remain internal, and availability depends on the revision being used. A successful tool call, test run, or package installation does not by itself prove complete delivery. The `forgeloop_system_state` tool reads the current status snapshot: implementation, actual validation, and known gaps.

`just contracts` checks constraints including layers, dependency direction, and cycles. `node scripts/ts/contracts.ts --metrics` emits the module dependency graph and dependency metrics after the checks pass. This output can serve as input for the architecture baseline. [Architecture contract](contracts/architecture.json) · [Check script](scripts/ts/contracts.ts)

### Architecture metric methods and readings

Select a commit under Reliability → Architecture evolution, then expand **Architecture metric methods and readings**. The catalog covers conformance, static structure, modularity, change history, contracts and data, runtime quality, and governance experiments. Each unavailable reading lists the evidence it requires.

Run `node scripts/ts/architecture-commits.ts --limit 30` in the ForgeLoop repository to refresh `reports/reliability/architecture-history.json`. For a custom reliability snapshot path, use `--out` to put the history beside that snapshot. The collector scans committed TypeScript source along the first-parent chain using the HEAD policy and the current checker. It reports propagation cost, cycle size, dependency depth, fan-in and fan-out, source changes, and changes in findings. Readings that require a missing parent or a complete graph remain unavailable. [Collector](scripts/ts/architecture-commits.ts)

## Development

Install [`just`](https://github.com/casey/just) (`brew install just`; CI pins 1.59.0) and use Node 26 and
the pnpm version declared in the [workspace manifest](package.json).
macOS is the daily development environment. GitHub Actions runs full checks, native compatibility tests, and isolated Docker scenarios.

```sh
git clone https://github.com/Lijiajin95/ForgeLoop.git
cd ForgeLoop
just setup
just check-light
just format
```

See the [development and CI commands](CONTRIBUTING.md#日常研发) for targeted tests, the local commit gate, and cloud verification.

For installation, model configuration, and profile selection, follow the library entry `ops.deployment` and the [plugin guide](packages/forgeloop/README.md). `just verify-plugin` runs a real host/model smoke test, and `just verify-e2e` runs the full real-model, real-tool delivery path from a candidate tarball; both require model authentication and are described in the deployment guide.

## Documentation

Most detailed project documentation is currently in Chinese.

| Document | Contents |
| --- | --- |
| Product and first-release plan | Library entry `product.goals` |
| Status and evidence | `forgeloop_system_state` |
| Architecture | Library entries `architecture.layers`, `architecture.storage`, `architecture.trust` |
| [Domain language](CONTEXT.md) | Business objects, identities, and lifecycle terminology |
| [Plugin guide](packages/forgeloop/README.md) | Plugin entry points and configuration |
| Deployment guide | Library entry `ops.deployment` |
| Documentation index | [docs/README.md](docs/README.md) |

## Contributing and license

Read [AGENTS.md](AGENTS.md) and [CONTRIBUTING.md](CONTRIBUTING.md) before making changes. Keep changes scoped, preserve ongoing work, and support critical behavior with tests and actual execution evidence.

A license for the code and documentation has not yet been selected. See [CONTRIBUTING.md](CONTRIBUTING.md) for the current distribution policy.
