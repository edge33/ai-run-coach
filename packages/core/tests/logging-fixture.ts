import pino from 'pino';

export function captureLogs(level = 'info') {
  const entries: Record<string, unknown>[] = [];
  const logger = pino(
    { level, base: undefined, timestamp: false },
    {
      write: (line) => {
        entries.push(JSON.parse(line));
      },
    },
  );
  return { logger, entries };
}
