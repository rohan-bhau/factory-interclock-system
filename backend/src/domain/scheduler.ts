import { corridorToGreenPhase, directionToGreenPhase } from './safety.js';
import type {
  Corridor,
  Direction,
  GreenPhase,
  PhaseScore,
  QueuedVehicle,
  VehicleType,
} from './types.js';

export const VEHICLE_PRIORITY_WEIGHTS: Record<VehicleType, number> = {
  EMPLOYEE_VEHICLE: 10,
  FORKLIFT: 25,
  TRUCK: 50,
  EMERGENCY: 1000,
};

const CORRIDOR_DIRECTIONS: Record<Corridor, readonly [Direction, Direction]> = {
  NORTH_SOUTH: ['NORTH', 'SOUTH'],
  EAST_WEST: ['EAST', 'WEST'],
};

export interface ScheduleDecision {
  targetPhase: GreenPhase | null;
  isEmergencyPreemption: boolean;
  emergencyDirection: Direction | null;
  scores: [PhaseScore, PhaseScore];
}

export function scoreCorridor(
  corridor: Corridor,
  vehicles: readonly QueuedVehicle[],
  now: Date,
): PhaseScore {
  const directions = CORRIDOR_DIRECTIONS[corridor];
  const corridorVehicles = vehicles.filter((vehicle) =>
    directions.includes(vehicle.direction),
  );

  if (corridorVehicles.length === 0) {
    return {
      corridor,
      targetPhase: corridorToGreenPhase(corridor),
      directions,
      queueCount: 0,
      highestVehiclePriority: 0,
      waitSeconds: 0,
      starvationBonus: 0,
      score: 0,
      tieBreakerDirection: directions[0],
    };
  }

  let highestVehiclePriority = 0;
  let oldestTimestamp = Number.POSITIVE_INFINITY;
  let oldestDirection: Direction = directions[0];

  for (const vehicle of corridorVehicles) {
    const weight = VEHICLE_PRIORITY_WEIGHTS[vehicle.vehicleType];
    if (weight > highestVehiclePriority) {
      highestVehiclePriority = weight;
    }

    const arrivedMs = vehicle.arrivedAt.getTime();
    if (
      arrivedMs < oldestTimestamp ||
      (arrivedMs === oldestTimestamp &&
        vehicle.direction.localeCompare(oldestDirection) < 0)
    ) {
      oldestTimestamp = arrivedMs;
      oldestDirection = vehicle.direction;
    }
  }

  const waitSeconds = Math.max(0, (now.getTime() - oldestTimestamp) / 1000);
  const starvationBonus = Math.min(Math.floor(waitSeconds / 30) * 20, 200);
  const score =
    corridorVehicles.length * 10 +
    highestVehiclePriority +
    Math.min(waitSeconds, 300) * 0.5 +
    starvationBonus;

  return {
    corridor,
    targetPhase: corridorToGreenPhase(corridor),
    directions,
    queueCount: corridorVehicles.length,
    highestVehiclePriority,
    waitSeconds,
    starvationBonus,
    score,
    tieBreakerDirection: oldestDirection,
  };
}

export function selectEmergencyVehicle(
  vehicles: readonly QueuedVehicle[],
): QueuedVehicle | null {
  const emergencies = vehicles.filter(
    (vehicle) => vehicle.vehicleType === 'EMERGENCY',
  );
  if (emergencies.length === 0) {
    return null;
  }

  emergencies.sort((a, b) => {
    const timeDiff = a.arrivedAt.getTime() - b.arrivedAt.getTime();
    if (timeDiff !== 0) {
      return timeDiff;
    }
    return a.direction.localeCompare(b.direction);
  });

  return emergencies[0] ?? null;
}

export function selectNextPhase(
  vehicles: readonly QueuedVehicle[],
  now: Date,
): ScheduleDecision {
  const nsScore = scoreCorridor('NORTH_SOUTH', vehicles, now);
  const ewScore = scoreCorridor('EAST_WEST', vehicles, now);
  const scores: [PhaseScore, PhaseScore] = [nsScore, ewScore];

  // Emergency preemption bypasses normal scoring while still enforcing clearance transitions downstream.
  const emergencyVehicle = selectEmergencyVehicle(vehicles);
  if (emergencyVehicle) {
    return {
      targetPhase: directionToGreenPhase(emergencyVehicle.direction),
      isEmergencyPreemption: true,
      emergencyDirection: emergencyVehicle.direction,
      scores,
    };
  }

  if (nsScore.queueCount === 0 && ewScore.queueCount === 0) {
    return {
      targetPhase: null,
      isEmergencyPreemption: false,
      emergencyDirection: null,
      scores,
    };
  }

  if (nsScore.score > ewScore.score) {
    return {
      targetPhase: nsScore.targetPhase,
      isEmergencyPreemption: false,
      emergencyDirection: null,
      scores,
    };
  }

  if (ewScore.score > nsScore.score) {
    return {
      targetPhase: ewScore.targetPhase,
      isEmergencyPreemption: false,
      emergencyDirection: null,
      scores,
    };
  }

  // Deterministic tie-breaker: longest waiting time first, then alphabetical direction name.
  if (nsScore.waitSeconds > ewScore.waitSeconds) {
    return {
      targetPhase: nsScore.targetPhase,
      isEmergencyPreemption: false,
      emergencyDirection: null,
      scores,
    };
  }

  if (ewScore.waitSeconds > nsScore.waitSeconds) {
    return {
      targetPhase: ewScore.targetPhase,
      isEmergencyPreemption: false,
      emergencyDirection: null,
      scores,
    };
  }

  const chosen =
    nsScore.tieBreakerDirection.localeCompare(ewScore.tieBreakerDirection) <= 0
      ? nsScore
      : ewScore;

  return {
    targetPhase: chosen.targetPhase,
    isEmergencyPreemption: false,
    emergencyDirection: null,
    scores,
  };
}
