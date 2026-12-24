export interface VelocityData {
  days: string[];
  completedCounts: number[];
  accuracyPctByDay: Array<number | null>;
  totalCompleted: number;
  avgCycleHours: number | null;
}

export interface TagTrendSeries {
  id: string;
  name: string;
  color: string;
  valuesMin: number[];
}

export interface TagTrendData {
  days: string[];
  series: TagTrendSeries[];
}

export interface RescheduleRecurringItem {
  repeatCfgId: string;
  title: string;
  done: number;
  skipped: number;
  missed: number;
}

export interface RescheduleRecurringData {
  totalReschedules: number;
  doneCount: number;
  skippedCount: number;
  missedCount: number;
  recurringItems: RescheduleRecurringItem[];
  rescheduleByDay: { days: string[]; counts: number[] };
}

export interface GoalHistoryData {
  days: string[];
  actualMin: number[];
  goalMin: number[];
  hitCount: number;
  currentStreak: number;
  bestStreak: number;
}

export interface DeviceBreakdownItem {
  deviceId: string;
  label: string;
  workMin: number;
  color: string;
}

export interface DeviceBreakdownData {
  items: DeviceBreakdownItem[];
  totalMin: number;
}

export interface PlanAdherenceData {
  days: string[];
  plannedCounts: number[];
  completedPlannedCounts: number[];
  unplannedCompletedCounts: number[];
  adherencePct: number | null;
}
