import type { MergedStoreData, SessionTuple } from '../../src/domain/types';

export function makeStore(
  sessions: SessionTuple[],
  overrides: Partial<MergedStoreData> = {},
): MergedStoreData {
  return {
    sessions,
    summaries: {},
    taskTitles: { t1: 'Task 1', t2: 'Task 2' },
    projectTitles: { p1: 'Alpha', p2: 'Beta' },
    taskParents: {},
    taskTags: {},
    tagTitles: {},
    dailyGoals: {},
    completions: [],
    reschedules: [],
    recurringEvents: [],
    recurringTitles: {},
    pendingRecurring: {},
    planSnapshots: {},
    deviceBuckets: [],
    ownDeviceId: 'dev1',
    ownDeviceLabel: '',
    taskNotes: {},
    habits: {},
    deletedHabitIds: [],
    deletedSessionKeys: [],
    activeSession: null,
    deviceCount: 1,
    pendingRollupCount: 0,
    oldestSessionMonth: '2026-12',
    ...overrides,
  };
}
