# Factory Floor Traffic & Bay Interlock System

An event-driven corridor interlock and supervisory control system for internal manufacturing plant logistics. Manages narrow multi-corridor junctions shared by forklifts, delivery trucks, employee vehicles, and emergency responders while enforcing strict safety invariants, deterministic scheduling, PLC command acknowledgement tracking, and crash recovery.

---

## Tech Stack

- **Backend:** Node.js, Express 5, TypeScript (strict), SQLite, Prisma ORM, Zod
- **Frontend:** React 19, Vite 6, TypeScript, Tailwind CSS 4, `lucide-react`
- **Testing:** Vitest, Supertest
- **API Documentation:** OpenAPI 3.0 ([docs/openapi.yaml](docs/openapi.yaml)) and Postman Collection ([docs/postman_collection.json](docs/postman_collection.json))
- **Real-Time Updates:** Polling every 1.5 seconds (MQTT intentionally omitted)

---

## 1. Architecture & Concurrency Strategy

### Strict 4-Layer Separation

```text
Transport Layer (backend/src/transport/)
  └── Express REST routes, strict Zod payload validation, centralized error handler
        │
Engine / Orchestration (backend/src/engine/)
  └── Per-junction serialized actor, non-blocking timer loop, startup crash recovery
        │
        ├── Domain Engine (backend/src/domain/)      [Zero HTTP / Prisma / React imports]
        │     └── Centralized safety invariants, state machine, deterministic scheduler, arbitration
        │
        ├── Persistence Layer (backend/src/persistence/)
        │     └── Prisma + SQLite repositories, atomic $transaction, optimistic version checks
        │
        └── Controller Adapter (backend/src/controller/)
              └── Simulated PLC adapter (AUTO_ACK, MANUAL, FORCE_NACK, FORCE_OFFLINE, DELAYED_ACK)
```

- **Framework-Agnostic Domain Engine:** `backend/src/domain/` contains only pure TypeScript functions and types. All safety invariants, phase transitions, scoring math, and arbitration policies are unit-tested without HTTP, React, or a database.
- **No Hardcoded Junctions:** `JUNCTION_A` is only created by the idempotent seed script (`prisma/seed.ts`). Additional junctions (`JUNCTION_B`, `JUNCTION_C`, etc.) are registered dynamically via `POST /api/junctions` and operate in full isolation.

### Non-Negotiable Safety Invariants (`backend/src/domain/safety.ts`)

1. `NORTH+SOUTH` and `EAST+WEST` corridors can never be active (`GREEN` or `YELLOW`) simultaneously.
2. Direct `GREEN -> GREEN` transitions are forbidden.
3. Mandatory clearance sequence: `GREEN -> YELLOW (5000ms) -> ALL_RED (2000ms) -> GREEN`. The 5s `YELLOW` and 2s `ALL_RED` clearance timers begin **only after** the controller `ACK` confirms the signal, so delayed acknowledgements never shorten physical clearance intervals.
4. Clients submit intents/commands (`MANUAL_GREEN_REQUEST`, `RETURN_TO_AUTOMATIC`), never raw signal states.
5. `desiredPhase`/`desiredSignals` and `actualPhase`/`actualSignals` are stored and tracked independently.
6. Issuing a controller command persists it first and updates only `desired*` state; `actual*` state updates only upon a valid matching `ACK`.
7. `NACK`, `OFFLINE`, command timeout, or mismatched acknowledged phase transitions the junction to `DEGRADED / FAIL_SAFE`.
8. No new `GREEN` command is ever issued while controller state is uncertain (`DEGRADED`, `OFFLINE`, pending command, or `desired !== actual`).
9. Emergency preemption and manual overrides always traverse the full `YELLOW -> ALL_RED -> GREEN` clearance sequence.

### Concurrency Strategy

- **Per-Junction Serialized Actor (`backend/src/engine/junctionActor.ts`):** All state-mutating work for a junction — telemetry ingestion, operator commands, emergency preemption, scheduler ticks, transition deadlines, and controller acknowledgements — is enqueued onto a per-junction async promise chain (`Map<junctionId, Promise>`). Events arriving milliseconds apart for the same junction execute strictly in FIFO order, while independent junctions (`JUNCTION_A`, `JUNCTION_B`) execute concurrently without blocking each other.
- **Database Integrity:** Telemetry ingestion (`event_id` deduplication, per-vehicle `sequence_no` check, queue update, and `AuditLog` append) executes inside a single Prisma `$transaction`. Junction mutations use optimistic concurrency (`WHERE id = ? AND version = ?`) and increment `version` atomically.
- **Immutable Audit History:** `AuditLog` is append-only at the repository layer and enforced at the SQLite database layer via `BEFORE UPDATE` and `BEFORE DELETE` triggers (`prisma/migrations/20261207010000_audit_log_immutability/migration.sql`).
- **Single-Process Limitation & Multi-Instance Production Path:** The in-memory `JunctionActorManager` serializes work within one Node.js process. In a horizontally scaled multi-instance deployment, per-junction serialization would move to PostgreSQL row-level locking (`SELECT ... FOR UPDATE` on the `Junction` row inside a transaction) combined with the existing `version` optimistic concurrency check and a distributed leader/lock (e.g., PostgreSQL advisory locks) for the background timer loop.

---

## 2. Scheduling & State Machine

### Deterministic Scoring Formula (`backend/src/domain/scheduler.ts`)

Each corridor (`NORTH_SOUTH` and `EAST_WEST`) is scored deterministically:

```text
score =
  (queueCount * 10)
  + highestVehiclePriority
  + min(waitSeconds, 300) * 0.5
  + min(floor(waitSeconds / 30) * 20, 200)
```

| Vehicle Type | Priority Weight |
|---|---:|
| `EMPLOYEE_VEHICLE` | 10 |
| `FORKLIFT` | 25 |
| `TRUCK` | 50 |
| `EMERGENCY` | 1000 (handled via separate immediate preemption path) |

- **Deterministic Tie-Breaker:** When corridor scores are equal, the corridor with the longer `waitSeconds` wins; if still tied, the alphabetically earlier direction name wins (`EAST` < `NORTH` < `SOUTH` < `WEST`).
- **Emergency Preemption Path:** Any queued `EMERGENCY` vehicle bypasses normal scoring, preempts both `AUTOMATIC` and `MANUAL` modes, and triggers a safe `YELLOW -> ALL_RED -> GREEN` transition toward the emergency corridor.

### State Machine & Arbitration Policies

- **Normal / Emergency / Manual Transition:**
  `ALL_RED -> NS_GREEN | EW_GREEN` (only when controller is synced and `ONLINE`).
  `NS_GREEN -> NS_YELLOW` (on ACK: hold 5000ms) `-> ALL_RED` (on ACK: hold 2000ms) `-> EW_GREEN`.
- **Non-Blocking Timers:** HTTP handlers never call `sleep()`. Transition deadlines and command timeouts are persisted in SQLite and evaluated asynchronously by `InterlockTimerLoop` (default 200ms tick with re-entrancy guard).
- **Conflicting Operator Commands:** If a clearance transition (`YELLOW` or `ALL_RED`) is already in flight toward another corridor, or a controller command is still `PENDING`, a conflicting `MANUAL_GREEN_REQUEST` is rejected with `409 Conflict` and logged in `AuditLog`.
- **Emergency During Manual Mode:** `EMERGENCY` has strict priority over `MANUAL`. Manual override fields are cleared, mode switches to `EMERGENCY`, and any subsequent `MANUAL_GREEN_REQUEST` or `RETURN_TO_AUTOMATIC` is rejected (`409 EMERGENCY_ACTIVE`) until all emergency vehicles clear.
- **Manual Override Expiration:** Configurable via `MANUAL_OVERRIDE_DURATION_MS` (default `300000` ms = 5 minutes). When expired, `InterlockTimerLoop` automatically reverts the junction to `AUTOMATIC` and records `MANUAL_OVERRIDE_EXPIRED`.

---

## 3. Crash Recovery Protocol

### Persisted State (`backend/prisma/schema.prisma`)

SQLite persists `Junction` (mode, desired/actual phase & signals, controller status, transition stage/target/timestamps/deadlines, manual override expiry, pending command ID, version), `ActiveVehicle` queues, `TelemetryEvent` deduplication records, `VehicleSequence` watermarks, `ControllerCommand` history, and immutable `AuditLog`.

### Recovery Procedure on Restart (`backend/src/engine/crashRecovery.ts`)

Before the HTTP server begins accepting traffic, `CrashRecoveryService.recoverAllOnStartup()` inspects every junction:

- **Clean Idle State** (`desiredPhase === actualPhase`, `pendingCommandId === null`, `transitionStage === 'IDLE'`, not `DEGRADED`): Preserved as-is along with queued vehicles.
- **Uncertain / Mid-Transition / Pending Command State** (crash during `YELLOW`, `ALL_RED`, or while awaiting PLC `ACK`):
  1. Never assumes an unacknowledged command executed or blindly resumes a prior `GREEN` phase.
  2. Marks any in-flight `PENDING` command as `SUPERSEDED`.
  3. Transitions the junction to `mode = DEGRADED`, `controllerStatus = DEGRADED`, `transitionStage = RECOVERY_ALL_RED`.
  4. Persists and dispatches a fresh safe `ALL_RED` command to the PLC.
  5. Waits for valid controller `ACK` confirming `ALL_RED`.
  6. Holds `ALL_RED` for the full 2000ms clearance period.
  7. Only after clearance completes does the junction log `RECOVERY_COMPLETED`, return to `AUTOMATIC` + `ONLINE`, and resume scheduling for persisted queues.

---

## 4. Assumptions / Questions / Requirement Issues

- **Why `junction_id` and `direction` are required in telemetry:** Because the system manages multiple junctions dynamically (`Junction A–D`) and tracks independent queues for `NORTH`, `SOUTH`, `EAST`, and `WEST`, every telemetry event must explicitly identify both the target junction and approach direction so queue counts, corridor scores, and emergency preemption targets are unambiguous.
- **Out-of-order `sequence_no` policy:** Sequence numbers are tracked per `(junction_id, vehicle_id)`. Any event with `sequence_no <= lastSequenceNo` is recorded as `OUT_OF_ORDER` in both `TelemetryEvent` and `AuditLog` without mutating queues.
- **Clearing a non-queued vehicle:** Rejected cleanly (`status: "REJECTED"`, logged in `AuditLog`) without decrementing any counter, ensuring queues never drop below `0`.
- **Malformed telemetry (HTTP 400):** Rejected at the strict Zod transport validator before persistence; valid-schema domain rejections (`DUPLICATE`, `OUT_OF_ORDER`, `REJECTED`) are persisted in `AuditLog`.
- **Delayed ACK default:** When `POST /api/controller/ack` is called with `status: "DELAYED_ACK"` and `delay_ms` is omitted, a default delay of `1000ms` is applied.

---

## 5. Implementation Status & Next Steps

### Completed
- Pure domain engine with centralized safety invariants, deterministic scheduler, state machine, and arbitration.
- SQLite + Prisma schema, migrations (including DB-level `AuditLog` immutability triggers), and idempotent `Junction A` seed.
- Per-junction serialized actor, atomic telemetry ingestion, non-blocking timer loop, PLC controller simulation (`AUTO_ACK`, `MANUAL`, `FORCE_NACK`, `FORCE_OFFLINE`, `DELAYED_ACK`), and startup crash recovery.
- Full REST API with strict Zod validation, OpenAPI 3.0 spec, and Postman collection.
- SCADA dark Operator Console (live 4-way intersection, operator controls, 1-click Concurrent Stress Test, filterable audit history, dynamic junction creation, error/offline handling).
- 28 automated Vitest + Supertest tests covering all 20 mandatory assessment scenarios plus delayed-ACK clearance timing, fake-timer loops, PLC adapter modes, and DB-level audit immutability.

### Next Steps (Production Hardening)
- Switch Prisma datasource from SQLite to PostgreSQL with row-level locking (`SELECT ... FOR UPDATE`) for multi-instance deployments.
- Add optional MQTT ingestion transport adapter alongside REST.
- Add Prometheus metrics and WebSocket/SSE push updates for sub-second dashboard latency.

---

## 6. AI / Tool Usage

- **AI Assistance:** Used an AI coding assistant during implementation for scaffolding boilerplate, drafting test cases, reviewing edge-case safety timing (ensuring clearance timers start on controller `ACK`), and preparing API documentation.
- **Engineering Verification:** All architectural boundaries, domain invariants, concurrency guarantees, and UI workflows were reviewed and verified locally via TypeScript strict checks, 28 automated Vitest/Supertest tests, production builds, and live browser testing.

---

## Local Setup & Commands

### Prerequisites
- Node.js 20+ and npm

### 1. Backend Setup

```bash
cd backend
cp .env.example .env
npm install
npx prisma migrate deploy
npm run prisma:seed
npm run dev
```

The API listens on `http://localhost:4000/api`.

#### Backend Environment Variables (`backend/.env.example`)
All variables are strictly validated at startup in `backend/src/config/env.ts` (missing values fail fast):

| Variable | Example | Description |
|---|---|---|
| `NODE_ENV` | `development` | `development`, `test`, or `production` |
| `PORT` | `4000` | HTTP server port |
| `DATABASE_URL` | `file:./dev.db` | SQLite database path |
| `CORS_ORIGIN` | `http://localhost:5173` | Comma-separated CORS allowlist |
| `YELLOW_DURATION_MS` | `5000` | Mandatory YELLOW hold duration after ACK |
| `ALL_RED_DURATION_MS` | `2000` | Mandatory ALL_RED hold duration after ACK |
| `MANUAL_OVERRIDE_DURATION_MS` | `300000` | Manual override expiration (5 minutes) |
| `CONTROLLER_COMMAND_TIMEOUT_MS` | `3000` | Pending PLC command timeout |
| `TIMER_TICK_INTERVAL_MS` | `200` | Background timer loop interval |
| `CONTROLLER_AUTO_ACK` | `true` | Enable automatic simulated PLC ACK |
| `CONTROLLER_AUTO_ACK_DELAY_MS` | `150` | Simulated PLC ACK latency |

### 2. Frontend Setup

```bash
cd frontend
cp .env.example .env
npm install
npm run dev
```

Open `http://localhost:5173` in your browser.

### 3. Testing & Builds

```bash
# Run all 28 unit and integration tests
cd backend && npm test

# Backend typecheck and build
cd backend && npm run typecheck && npm run build

# Frontend typecheck and production build
cd frontend && npm run typecheck && npm run build
```

---

## API Reference & Sample Requests

Full specification: [docs/openapi.yaml](docs/openapi.yaml) · Postman Collection: [docs/postman_collection.json](docs/postman_collection.json)

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/health` | Service health and junction count |
| `GET` | `/api/junctions` | List all junctions with queues, scores, and PLC state |
| `POST` | `/api/junctions` | Create a new junction dynamically |
| `GET` | `/api/junctions/:id` | Get junction details by ID or code |
| `GET` | `/api/junctions/:id/history` | Filterable immutable audit log (`event_type`, `direction`, `mode`, `limit`) |
| `POST` | `/api/telemetry/events` | Ingest `VEHICLE_ARRIVED` / `VEHICLE_CLEARED` telemetry |
| `POST` | `/api/junctions/:id/commands` | Submit `MANUAL_GREEN_REQUEST` or `RETURN_TO_AUTOMATIC` |
| `POST` | `/api/controller/ack` | Submit PLC `ACK`, `NACK`, `OFFLINE`, or `DELAYED_ACK` |
| `POST` | `/api/junctions/:id/recover` | Initiate safe `ALL_RED` recovery for a degraded junction |
| `POST` | `/api/junctions/:id/controller-mode` | Switch simulated PLC behavior for a junction |

### Sample Requests

```bash
# Ingest a truck arrival on NORTH at Junction A
curl -X POST http://localhost:4000/api/telemetry/events \
  -H "Content-Type: application/json" \
  -d '{
    "event_id": "evt-001",
    "junction_id": "JUNCTION_A",
    "vehicle_id": "TRK-101",
    "vehicle_type": "TRUCK",
    "event_type": "VEHICLE_ARRIVED",
    "direction": "NORTH",
    "sequence_no": 1,
    "timestamp": "2026-12-07T06:00:00.000Z"
  }'

# Request manual green for EAST corridor
curl -X POST http://localhost:4000/api/junctions/JUNCTION_A/commands \
  -H "Content-Type: application/json" \
  -d '{
    "command": "MANUAL_GREEN_REQUEST",
    "direction": "EAST",
    "operator_id": "op-01"
  }'

# Create Junction B dynamically
curl -X POST http://localhost:4000/api/junctions \
  -H "Content-Type: application/json" \
  -d '{
    "code": "JUNCTION_B",
    "name": "Junction B - West Loading Bay"
  }'
```
