import { describe, expect, it } from 'vitest';
import type { ExperimentRun } from './api';
import {
  archiveCondition,
  archivedSeries,
  canAssociateBdf,
  filterArchive,
  isRunning,
} from './archiveView';

const run: ExperimentRun = {
  runId: 'd132471c-1',
  subjectId: 'S-01',
  userId: 'operator',
  kind: 'personal_calibration',
  status: 'completed',
  mode: 'formal',
  bdfFiles: [],
  condition: null,
  emotion: null,
  method: null,
  durationMinutes: null,
  startedAt: '2026-11-10T09:45:20Z',
  endedAt: '2026-11-10T09:55:20Z',
  expectedRecordingName: null,
  externalRecordingConfirmedAt: null,
  protocolVersion: 'v1',
  eventMappingVersion: 'v1',
};

describe('experiment archive', () => {
  it('shows the real condition for legacy baselines and finds labeled hardware tests', () => {
    const baseline = {
      ...run,
      kind: 'effect_evaluation',
      emotion: 'depression',
      condition: 'natural_recovery',
      method: 'music',
    };
    const music = { ...baseline, condition: 'regulation', hardwareTest: true };
    expect(archiveCondition(baseline)).toBe('悲伤（抑郁类素材） · 基线条件（自然恢复）');
    expect(filterArchive([baseline, music], '抑郁')).toEqual([baseline, music]);
    expect(filterArchive([baseline, music], '音乐')).toEqual([music]);
    expect(filterArchive([baseline, music], '空载联调')).toEqual([music]);
    expect(archiveCondition(run)).toBe('');
  });
  it('finds all matching series rounds separately from legacy entries', () => {
    const items = [1, 2].map((round) => ({
      ...run,
      kind: 'effect_evaluation',
      protocolVersion: 'effect_sequence_v2',
      materials: { seriesId: 'plan-A', round, rounds: 2 },
    }));
    expect(filterArchive([run, ...items], 'PLAN-A')).toEqual(items);
    expect(archivedSeries(items[1])).toEqual({ seriesId: 'plan-A', round: 2, rounds: 2 });
    expect(archivedSeries({ ...items[0], materials: { round: -1 } })).toBeNull();
  });
  it('searches the full history before pagination, preserving the order returned by the worker', () => {
    const earlier = { ...run, runId: 'f0-ba32-9', subjectId: 'S-02' };
    const runs = [run, earlier];
    expect(filterArchive(runs, '  s- ')).toEqual(runs);
    expect(filterArchive(runs, 'S-01')).toEqual([run]);
    expect(filterArchive(runs, ' BA32 ')).toEqual([earlier]);
    expect(filterArchive(runs, 'none')).toEqual([]);
    expect(filterArchive(runs, ' ')).toBe(runs);
  });

  it.each(['active', 'running'])('protects %s runs', (status) => {
    const current = { ...run, status };
    expect(isRunning(current)).toBe(true);
    expect(canAssociateBdf(current)).toBe(false);
  });

  it.each(['completed', 'aborted', 'interrupted', 'failed'])(
    'only archives closed formal runs (%s)',
    (status) => {
      expect(isRunning({ ...run, status })).toBe(false);
      expect(canAssociateBdf({ ...run, status })).toBe(true);
      expect(canAssociateBdf({ ...run, status, mode: 'rehearsal' })).toBe(false);
    },
  );
});
