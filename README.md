# RicStack — Autonomous AI Software Factory

**RicStack** is a standalone, project-agnostic AI Software Factory that turns either:
- **Application Ideas + Figma Design URLs** (greenfield new GitHub repositories OR existing repositories), or
- **GitHub Issues labeled `factory`**

into tested, reviewed, human-approved, and delivered software via a deterministic, resumable pipeline:

`Intake → Design Inspection (Figma MCP) → Routing & Repo Setup → Specification → Architecture → [Human Plan Approval] → Builder → Deterministic Gate → Parallel Reviewers → Review Loop → Approver → [Human Delivery Approval] → Sync, Re-Gate & Merge`

## Architecture

RicStack is a TypeScript ESM monorepo (`npm` workspaces, Node.js `>=22.5` with built-in `node:sqlite`, zero unnecessary runtime dependencies):

- `packages/core` — `.ricstack/config.yaml` loader & JSON Schema validator (`schemas/config.schema.json`), deterministic state machine, risk/surface router, escalation policy, structured output schemas, Markdown renderers, secret redactor, and untrusted input framing.
- `packages/persistence` — Async `PersistenceStore` abstraction (PostgreSQL-ready), `SqlitePersistenceStore` (`node:sqlite` with migrations v1–v2, transactions, job leases, single-use approval tokens, notification log, usage/cost ledger, events), and atomic secret-redacting `ArtifactStore`.
- `packages/providers` — Extensible `ModelProvider` abstraction, `ProviderRegistry`, USD pricing calculator, `MockProvider`, and `OpenAIProvider`.
- `packages/runtimes` — Pluggable `AgentRuntime` adapters: role-enforced `NativeToolRuntime`, `MockRuntime`, and `ExternalCliRuntime`.
- `packages/figma` — Streamable HTTP Figma MCP client (`HttpFigmaMcpGateway` supporting Figma Desktop `http://127.0.0.1:3845/mcp` and remote `https://mcp.figma.com/mcp`, zero external deps) + `InMemoryFigmaMcpGateway` + Figma URL parser.
- `packages/notifications` — `MailMooseEmailGateway` (native `fetch` to `POST https://www.mailmoose.dev/api/v1/messages`, storing `messageId` & `threadId` for future inbound replies), `InMemoryEmailGateway`, HMAC-SHA256 single-use `ApprovalTokenService`, HTML email templates, and `FactoryNotifier`.
- `packages/github` — Orchestrator-only `GitHubGateway` (`RestGitHubGateway` + `InMemoryGitHubGateway`) supporting repo creation (`createRepository`), issues, labels, idempotent comments, draft PRs, ready transitions, and PR merges.
- `packages/execution` — `GitManager` (isolated worktrees, base-branch push protection, base sync/conflict abort), deterministic `GateRunner` (authoritative main-checkout checks + `protectedPaths`), and `PortAllocator`.
- `packages/orchestrator` — Complete workflow engine supporting both Idea+Figma submissions and GitHub `factory` issue queues, parallel reviewers, Option A human approval checkpoints (`plan`, `escalation`, `delivery`), retry/feedback loops, crash recovery, and `OrchestratorEventBus`.
- `packages/cli` — `ricstack` CLI (`init`, `doctor`, `submit`, `queue`, `run`, `status`, `approve`, `feedback`, `reject`, `dashboard`).
- `packages/dashboard` — Node HTTP + SSE API server (`POST /api/submissions`, `GET/POST /api/approvals/:token`, job actions) + Vite/React monitoring board, submission form, and email-link approval view.

## Safety Guarantees

- **Strict Orchestrator-Owned Credential Isolation:** Agents never access `GITHUB_TOKEN`, `FIGMA_ACCESS_TOKEN`, `MAILMOOSE_API_KEY`, or approval signing secrets. Builders work strictly inside isolated Git worktrees with blocked `git push` / `gh` commands and sanitized environments.
- **No Direct Push to Main:** `GitManager` enforces `branchPrefix` and refuses remote operations on the base branch.
- **Deterministic Gate & Protected Paths:** Checks run from the trusted main checkout's `.ricstack/config.yaml` inside each job's worktree; modifying `protectedPaths` fails the gate; reviewers never run on a failing gate.
- **Single-Use Signed Approval Links:** Approval tokens are cryptographically random, stored only as HMAC-SHA256 hashes with TTL expiration, and atomically marked used on consumption.
- **Untrusted Input & Secret Redaction:** GitHub issues, submitted ideas, and Figma labels are framed as untrusted data; secrets (`ghp_`, `sk-`, `mm_live_`, `figd_`, etc.) are redacted across prompts, artifacts, logs, and outbound emails.

## Quick Start

```bash
# Build all 11 workspace packages and the Vite/React dashboard
npm run build

# Run all unit, integration, and end-to-end tests
npm test

# Initialize RicStack in any target Git repository
node packages/cli/dist/bin.js init --repo /path/to/your-repo

# Verify repository readiness
node packages/cli/dist/bin.js doctor --repo /path/to/your-repo --run-checks

# Submit an App Idea + Figma Design URL via CLI
GITHUB_TOKEN=... OPENAI_API_KEY=... MAILMOOSE_API_KEY=... \
  node packages/cli/dist/bin.js submit \
  --repo /path/to/your-repo \
  --title "Expense Tracker" \
  --idea "Build a personal expense tracker matching the Figma design" \
  --figma "https://www.figma.com/design/FILE_KEY/App?node-id=1-2" \
  --email "you@example.com" \
  --run

# Or start the interactive Dashboard + Approval Portal
node packages/cli/dist/bin.js dashboard --repo /path/to/your-repo --port 4173
```
