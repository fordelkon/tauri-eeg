import type { TriggerPort } from './api';

export function preferredTriggerPort(ports: TriggerPort[], currentPort = ''): string {
  const candidates = ports.filter(({ kind }) => kind !== 'bluetooth');
  if (candidates.some(({ portName }) => portName === currentPort)) return currentPort;
  // Earlier desktop builds did not always include structured port metadata.
  const usb = candidates.filter(
    ({ kind, description }) => kind === 'usb' || /\b(USB|FTDI|BioSemi)\b/i.test(description),
  );
  const ftdi = usb.filter((port) => port.ftdi || /\bFTDI\b/i.test(port.description));
  const preferred = ftdi.length > 0 ? ftdi : usb;
  return preferred.length === 1 ? preferred[0].portName : '';
}
