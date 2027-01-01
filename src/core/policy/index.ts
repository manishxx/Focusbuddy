/** The intervention policy (ALERT_SPEC v1.0, ARCHITECTURE §3): pure, no clock, no chrome. */
export {
  COOLDOWN_DEFAULT_MIN,
  COOLDOWN_FLOOR_MIN,
  DEFAULT_MAX_PER_HOUR,
  DEFAULT_MAX_PER_SESSION,
  HARD_MAX_PER_HOUR,
  HOUR_MS,
  MAX_LEVEL,
  MAX_REPEATS_PER_EPISODE,
  MIN_LEVEL,
  QUIET_HOURS_LEVEL,
  RUNG_CHANNELS,
  cooldownMs,
  decideAlert,
  decidedLevel,
  deliverableLevel,
  deliveriesInLastHour,
  highestDeliverableLevel,
  hourlyLimit,
  ladderRungs,
  missingChannels,
  levelIsDeliverable,
  sessionLimit,
} from "./alert";
export type { AlertContext, AlertDecision, DeliverableChannels, SilenceReason } from "./alert";
export { MINUTES_PER_DAY, inQuietHours, localMinuteOfDay, minuteOfDay } from "./quiet";
