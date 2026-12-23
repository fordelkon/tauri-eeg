import { describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { createRun, inspectReservedBdf, type TriggerPort } from './api';
import { parseExperimentPreferences } from './settings';
import { describeRecordingProbe } from './recordingProbe';
import { preferredTriggerPort } from './triggerPorts';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const bluetooth: TriggerPort = { kind: 'bluetooth', portName: 'COM3', description: '蓝牙' };
const unknown: TriggerPort = { kind: 'unknown', portName: 'COM4', description: '串口设备' };
const usb: TriggerPort = { kind: 'usb', portName: 'COM5', description: '串行设备' };
const trigger: TriggerPort = { ...usb, portName: 'COM8', ftdi: true };

describe('trigger port selection', () => {
  it('prefers FTDI over USB over generic ports and never defaults to Bluetooth', () => {
    expect(preferredTriggerPort([bluetooth, unknown, usb, trigger])).toBe('COM8');
    expect(preferredTriggerPort([bluetooth, unknown, usb])).toBe('COM5');
    expect(preferredTriggerPort([bluetooth, unknown])).toBe('');
    expect(preferredTriggerPort([bluetooth], 'COM3')).toBe('');
    expect(preferredTriggerPort([{ ...unknown, description: 'BioSemi USB' }])).toBe('COM4');
  });
  it('allows explicit selection and avoids guessing between equal candidates', () => {
    const another = { ...trigger, portName: 'COM6' };
    expect(preferredTriggerPort([trigger, another])).toBe('');
    expect(preferredTriggerPort([trigger, another], 'COM6')).toBe('COM6');
    expect(preferredTriggerPort([trigger, unknown], 'COM4')).toBe('COM4');
    expect(preferredTriggerPort([trigger, unknown], 'COM6')).toBe('COM8');
  });
});

describe('recording inspection', () => {
  it('accepts only explicit dual-computer recording, and only waives local absence', async () => {
    const prefs = { mode: 'formal', expectedRecordingName: 'sub-01.bdf' };
    for (const value of ['true', 1, false, null])
      expect(
        parseExperimentPreferences(JSON.stringify({ ...prefs, remoteRecording: value }))
          .remoteRecording,
      ).toBeFalsy();
    const confirmed = parseExperimentPreferences(
      JSON.stringify({ ...prefs, remoteRecording: true }),
    );
    expect(confirmed.remoteRecording).toBe(true);
    expect(describeRecordingProbe({ state: 'missing' }, true).blocked).toBe(false);
    for (const state of ['unreserved', 'invalid', 'finalized'] as const)
      expect(describeRecordingProbe({ state }, true).blocked).toBe(true);
    await createRun({
      ...confirmed,
      userId: 'account',
      subjectId: 'sub-01',
      flowKind: 'personal_calibration',
      externalRecordingConfirmed: true,
    });
    expect(invoke).toHaveBeenCalledWith('experiment_start', {
      remoteRecording: true,
      input: expect.objectContaining({
        kind: 'personal_calibration',
        expectedRecordingName: 'sub-01.bdf',
      }),
    });
  });
  it('sends the exact user, subject and reserved name to the desktop', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ state: 'missing' });
    const path = 'C:/test/synthetic.bdf';
    await expect(inspectReservedBdf('user', 'sub-01', path)).resolves.toEqual({ state: 'missing' });
    expect(invoke).toHaveBeenCalledWith('inspect_reserved_bdf', {
      userId: 'user',
      subjectId: 'sub-01',
      path,
    });
  });
  it('blocks a missing, mismatched, finalized or invalid recording', () => {
    for (const state of ['missing', 'unreserved', 'finalized', 'invalid'] as const)
      expect(describeRecordingProbe({ state }).blocked).toBe(true);
  });
  it('distinguishes buffering, file locks and data without assuming recording', () => {
    expect(describeRecordingProbe({ state: 'pending' })).toMatchObject({
      blocked: false,
      text: expect.stringContaining('Paused'),
    });
    expect(describeRecordingProbe({ state: 'data', bytes: 1048576 })).toMatchObject({
      blocked: false,
      text: expect.stringContaining('1.00 MiB'),
    });
    expect(describeRecordingProbe({ state: 'unavailable' })).toEqual(describeRecordingProbe(null));
    expect(describeRecordingProbe(null)).toMatchObject({
      blocked: false,
      text: expect.stringContaining('手动核对'),
    });
  });
});
