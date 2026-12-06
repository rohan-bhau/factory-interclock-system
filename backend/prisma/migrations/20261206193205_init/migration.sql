-- CreateTable
CREATE TABLE "Junction" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'AUTOMATIC',
    "desiredPhase" TEXT NOT NULL DEFAULT 'ALL_RED',
    "actualPhase" TEXT NOT NULL DEFAULT 'ALL_RED',
    "desiredSignals" TEXT NOT NULL,
    "actualSignals" TEXT NOT NULL,
    "controllerStatus" TEXT NOT NULL DEFAULT 'ONLINE',
    "transitionStage" TEXT NOT NULL DEFAULT 'IDLE',
    "transitionTargetPhase" TEXT,
    "transitionStartedAt" DATETIME,
    "transitionDeadlineAt" DATETIME,
    "phaseStartedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "manualTargetPhase" TEXT,
    "manualExpiresAt" DATETIME,
    "emergencyDirection" TEXT,
    "pendingCommandId" TEXT,
    "degradedReason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ActiveVehicle" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "junctionId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "vehicleType" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "arrivedAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ActiveVehicle_junctionId_fkey" FOREIGN KEY ("junctionId") REFERENCES "Junction" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TelemetryEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "eventId" TEXT NOT NULL,
    "junctionId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "vehicleType" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "sequenceNo" INTEGER NOT NULL,
    "eventTimestamp" DATETIME NOT NULL,
    "processingStatus" TEXT NOT NULL,
    "rejectionReason" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TelemetryEvent_junctionId_fkey" FOREIGN KEY ("junctionId") REFERENCES "Junction" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "VehicleSequence" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "junctionId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "lastSequenceNo" INTEGER NOT NULL,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "VehicleSequence_junctionId_fkey" FOREIGN KEY ("junctionId") REFERENCES "Junction" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ControllerCommand" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "commandId" TEXT NOT NULL,
    "junctionId" TEXT NOT NULL,
    "targetPhase" TEXT NOT NULL,
    "desiredSignals" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "acknowledgedPhase" TEXT,
    "failureReason" TEXT,
    "sentAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "timeoutAt" DATETIME NOT NULL,
    "ackedAt" DATETIME,
    CONSTRAINT "ControllerCommand_junctionId_fkey" FOREIGN KEY ("junctionId") REFERENCES "Junction" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "junctionId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "direction" TEXT,
    "vehicleId" TEXT,
    "mode" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "details" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AuditLog_junctionId_fkey" FOREIGN KEY ("junctionId") REFERENCES "Junction" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "Junction_code_key" ON "Junction"("code");

-- CreateIndex
CREATE INDEX "ActiveVehicle_junctionId_direction_idx" ON "ActiveVehicle"("junctionId", "direction");

-- CreateIndex
CREATE UNIQUE INDEX "ActiveVehicle_junctionId_vehicleId_key" ON "ActiveVehicle"("junctionId", "vehicleId");

-- CreateIndex
CREATE UNIQUE INDEX "TelemetryEvent_eventId_key" ON "TelemetryEvent"("eventId");

-- CreateIndex
CREATE INDEX "TelemetryEvent_junctionId_createdAt_idx" ON "TelemetryEvent"("junctionId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "VehicleSequence_junctionId_vehicleId_key" ON "VehicleSequence"("junctionId", "vehicleId");

-- CreateIndex
CREATE UNIQUE INDEX "ControllerCommand_commandId_key" ON "ControllerCommand"("commandId");

-- CreateIndex
CREATE INDEX "ControllerCommand_junctionId_sentAt_idx" ON "ControllerCommand"("junctionId", "sentAt");

-- CreateIndex
CREATE INDEX "AuditLog_junctionId_createdAt_idx" ON "AuditLog"("junctionId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_junctionId_eventType_idx" ON "AuditLog"("junctionId", "eventType");

-- CreateIndex
CREATE INDEX "AuditLog_junctionId_direction_idx" ON "AuditLog"("junctionId", "direction");

-- CreateIndex
CREATE INDEX "AuditLog_junctionId_mode_idx" ON "AuditLog"("junctionId", "mode");
