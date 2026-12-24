import { describe, expect, it } from 'vitest';
import type { ExperimentRun } from '../../experiment/api';
import { sessionChoice } from './sessionChoice';
import type { EffectPreparationDraft } from './effectPreparationHandoff';
import {
  filterArchive,
  hasSession,
  nextSession,
  sessionLabel,
  sessionMatrix,
  sessionProgress,
  subjectSessions,
} from '../../experiment/archiveView';

const scope = {
  userId: 'lab',
  subjectId: 'sub-001',
  session: 2,
  emotion: 'depression',
  hardwareTest: false,
};

const run: ExperimentRun = {
  ...scope,
  runId: 'baseline',
  kind: 'effect_evaluation',
  status: 'completed',
  mode: 'formal',
  bdfFiles: [],
  condition: 'natural_recovery',
  method: null,
  durationMinutes: 1,
  startedAt: '2026-12-24T10:00:00Z',
  endedAt: '2026-12-24T10:05:00Z',
  expectedRecordingName: 'C:/fixture/ses-02/run-03.bdf',
  externalRecordingConfirmedAt: null,
  protocolVersion: 'v1',
  eventMappingVersion: 'v1',
};

describe('Session selection', () => {
  const draft: EffectPreparationDraft = {
    condition: 'regulation',
    method: 'music',
    subjectId: 'sub-001',
    emotion: 'fear',
    durationMinutes: 0.5,
    session: 3,
  };

  it('changes only the single run fields and preserves the visit and comparable durations', () => {
    expect(sessionChoice(draft, 'fear', 'music')).toBeNull();
    expect(
      sessionChoice(
        { ...draft, options: { rounds: 2, inductionCount: 1, regulationCount: 2 } },
        'anxiety',
        'video',
      ),
    ).toBeNull();
    expect(sessionChoice(draft, 'anxiety', 'video')).toEqual({
      emotion: 'anxiety',
      condition: 'regulation',
      method: 'video',
      durationMinutes: 1,
    });
    expect(sessionChoice(draft, 'fear', 'baseline')).toMatchObject({
      condition: 'natural_recovery',
      durationMinutes: 1,
    });
    expect(sessionChoice(draft, 'depression', 'music')?.durationMinutes).toBe(0.5);
    const single = { ...draft, durationMinutes: 3, durationChosen: true };
    const baseline = { ...single, ...sessionChoice(single, 'fear', 'baseline') };
    expect(baseline).toMatchObject({ session: 3, durationMinutes: 3, durationChosen: true });
    expect(sessionChoice(baseline, 'fear', 'baseline')).toBeNull();
    expect(sessionChoice(baseline, 'fear', 'video')?.durationMinutes).toBe(3);
  });
  it('uses explicit visit numbers across purposes and emotions for the exact subject', () => {
    const history: ExperimentRun[] = [
      run,
      { ...run, session: 1, emotion: 'fear' },
      { ...run, session: 3, hardwareTest: true, status: 'aborted' },
      { ...run, session: 5, emotion: 'anxiety' },
      { ...run, session: 5, condition: 'regulation', method: 'video' },
      { ...run, session: 6, userId: 'another' },
      { ...run, session: 7, subjectId: 'sub-01' },
      { ...run, session: 8, mode: 'rehearsal' },
      { ...run, session: 9, kind: 'personal_calibration' },
      { ...run, session: undefined },
    ];
    expect(subjectSessions(history, 'lab', ' sub-001 ')).toEqual([1, 2, 3, 5]);
    expect(nextSession(history, 'lab', 'sub-001', 1)).toBe(6);
    expect(nextSession(history, 'lab', 'sub-001', 9)).toBe(10);
    expect(nextSession(history, 'lab', '', 1)).toBeNull();
    expect(nextSession(history, 'lab', 'sub-001', 999)).toBeNull();
    expect(nextSession([{ ...run, session: 999 }], 'lab', 'sub-001', 1)).toBeNull();
  });

  it('searches by exact visit without guessing from the filename or run index', () => {
    const records = [run, { ...run, session: undefined }, { ...run, session: 20 }];
    for (const query of ['ses-02', 'Session 2', '访视 02']) {
      expect(filterArchive(records, query)).toEqual([run]);
    }
    expect(sessionLabel(2)).toBe('ses-02');
    expect(sessionLabel(105)).toBe('ses-105');
    for (const session of [0, 1000, -1, 1.5, undefined, NaN]) {
      expect(hasSession({ ...run, session })).toBe(false);
    }
  });

  it('distinguishes completed runs and BDF associations without counting volumes as repeats', () => {
    const completed: ExperimentRun[] = [
      run,
      { ...run, runId: 'retest', bdfFiles: ['1.bdf', '2.bdf'] },
      { ...run, runId: 'video', condition: 'regulation', method: 'video' },
      { ...run, runId: 'test', condition: 'regulation', method: 'music', hardwareTest: true },
    ];
    expect(sessionProgress(completed, scope)).toEqual({
      baseline: { completed: 2, linked: 1 },
      video: { completed: 1, linked: 0 },
      music: { completed: 0, linked: 0 },
    });
    expect(sessionProgress(completed, { ...scope, hardwareTest: true }).music.completed).toBe(1);
  });

  it('ignores other visits, scopes, invalid conditions and incomplete runs', () => {
    const unrelated: Partial<ExperimentRun>[] = [
      { userId: 'other' },
      { subjectId: 'sub-01' },
      { session: 1 },
      { session: undefined },
      { kind: 'personal_calibration' },
      { emotion: 'anxiety' },
      { hardwareTest: true },
      { mode: 'rehearsal' },
      { status: 'aborted' },
      { status: 'running' },
      { condition: 'regulation', method: null },
      { condition: 'regulation', method: 'baseline' },
      { method: 'video' },
    ];
    expect(
      sessionProgress(
        unrelated.map((patch) => ({ ...run, ...patch })),
        scope,
      ),
    ).toEqual(sessionProgress([], scope));
  });

  it('counts nine distinct cells and keeps repeats within the same cell', () => {
    const records = ['depression', 'fear', 'anxiety'].flatMap((emotion) => [
      { ...run, emotion, runId: emotion + '-baseline' },
      { ...run, emotion, runId: emotion + '-music', condition: 'regulation', method: 'music' },
      { ...run, emotion, runId: emotion + '-video', condition: 'regulation', method: 'video' },
    ]);
    const partial = sessionMatrix([...records.slice(0, 5), run], scope);
    expect(partial.completed).toBe(5);
    expect(partial.rows.find((row) => row.value === 'depression')?.completed).toBe(3);
    expect(sessionMatrix([...records, run], scope).completed).toBe(9);
  });
});
