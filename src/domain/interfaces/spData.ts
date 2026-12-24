import type { HabitRecord } from '../types/session';

export interface TaskLike {
  id: string;
  title: string;
  notes?: string;
  parentId?: string | null;
  projectId?: string | null;
  tagIds?: string[];
  subTaskIds?: string[];
  timeEstimate?: number;
  timeSpent?: number;
  timeSpentOnDay?: Record<string, number>;
  isDone?: boolean;
  doneOn?: number | null;
  repeatCfgId?: string | null;
}

export interface ProjectLike {
  id: string;
  title: string;
  theme?: { primary?: string };
  workStart?: Record<string, number>;
  workEnd?: Record<string, number>;
  breakTime?: Record<string, number>;
  breakNr?: Record<string, number>;
}

export interface TagLike {
  id: string;
  title: string;
  color?: string | null;
}

export interface SpDataInput {
  tasks: TaskLike[];
  archivedTasks: TaskLike[];
  projects: ProjectLike[];
  tags: TagLike[];
  simpleCounters?: Record<string, HabitRecord>;
  workContextWorkStart?: Record<string, number>;
  workContextWorkEnd?: Record<string, number>;
  workContextBreakTime?: Record<string, number>;
  workContextBreakNr?: Record<string, number>;
}
