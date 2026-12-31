import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as tar from 'tar';
import type { FileLogger } from '../file.logger';

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);
const line = (message: string, date: Date) =>
  JSON.stringify({
    timestamp: date.toISOString(),
    level: 'log',
    context: '',
    message,
  }) + '\n';

// Uses real files in a temporary folder: the rotation only makes sense on disk
describe('FileLogger', () => {
  let root: string;
  let logs: string;
  let archives: string;
  let logFile: string;
  let logger: FileLogger;
  let consoleError: jest.SpyInstance;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'osg-logger-'));
    logs = join(root, 'logs');
    archives = join(logs, 'archives');
    logFile = join(logs, 'app.log');
    // The paths are computed from the working directory when the module loads
    jest.spyOn(process, 'cwd').mockReturnValue(root);
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      logger = new (require('../file.logger').FileLogger)();
    });
    jest.spyOn(logger['nestLogger'], 'log').mockImplementation();
    consoleError = jest.spyOn(logger['nestLogger'], 'error');
    consoleError.mockImplementation();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });

  const write = (message: unknown, context?: string) =>
    logger['write']('log', message, context);
  const readEntries = async () =>
    (await readFile(logFile, 'utf-8'))
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));

  const addArchive = async (name: string, content: string, mtime: Date) => {
    await mkdir(archives, { recursive: true });
    await writeFile(logFile, content);
    const file = join(archives, name);
    await tar.create({ gzip: true, file, cwd: logs }, ['app.log']);
    await utimes(file, mtime, mtime);
    await rm(logFile);
  };

  it('should append one JSON entry per message', async () => {
    await write('hello', 'Auth');
    await write({ code: 42 });

    expect(await readEntries()).toEqual([
      {
        timestamp: expect.any(String),
        level: 'log',
        context: 'Auth',
        message: 'hello',
      },
      {
        timestamp: expect.any(String),
        level: 'log',
        context: '',
        message: '{"code":42}',
      },
    ]);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('should purge the entries older than two months', async () => {
    await mkdir(archives, { recursive: true });
    await writeFile(
      logFile,
      line('too old', daysAgo(61)) + line('recent', daysAgo(59)),
    );
    await write('new');

    const messages = (await readEntries()).map((e) => e.message);
    expect(messages).toEqual(['recent', 'new']);
  });

  it('should archive the log when the latest archive is outdated', async () => {
    await addArchive('logs-a.tar.gz', line('a', daysAgo(300)), daysAgo(300));
    await addArchive('logs-b.tar.gz', line('b', daysAgo(200)), daysAgo(200));
    await addArchive('logs-c.tar.gz', line('c', daysAgo(100)), daysAgo(100));
    await write('new');

    const today = new Date().toISOString().slice(0, 10);
    expect((await readdir(archives)).sort()).toEqual([
      `logs-${today}.tar.gz`,
      'logs-b.tar.gz',
      'logs-c.tar.gz',
    ]);
  });

  it('should not archive again when the latest archive is recent', async () => {
    await addArchive('logs-1.tar.gz', line('a', daysAgo(10)), daysAgo(10));
    await write('new');
    expect(await readdir(archives)).toEqual(['logs-1.tar.gz']);
  });

  it.each([
    { name: 'empty', prepare: () => addArchive('x.tar.gz', '', daysAgo(1)) },
    {
      name: 'unreadable',
      prepare: () => addArchive('x.tar.gz', 'not json', daysAgo(1)),
    },
  ])('should archive the log when the latest is $name', async (scenario) => {
    await scenario.prepare();
    await write('new');
    expect(await readdir(archives)).toHaveLength(2);
  });

  it('should keep the message when the rotation fails', async () => {
    await mkdir(archives, { recursive: true });
    await writeFile(logFile, 'corrupted line\n');
    await write('new');

    expect(consoleError).toHaveBeenCalledWith(
      'Rotation failed — log file may be inconsistent',
    );
    expect(await readFile(logFile, 'utf-8')).toContain('"message":"new"');
  });

  it('should keep logging when the archives folder disappears', async () => {
    await write('first');
    await rm(archives, { recursive: true });
    await write('second');
    expect(await readEntries()).toHaveLength(2);
  });

  it('should fall back to the console when the folder is not writable', async () => {
    await writeFile(logs, 'a file instead of a folder');
    await write('new');
    expect(consoleError).toHaveBeenCalledWith(
      'Failed to write to log file — falling back to console only',
    );
  });

  it.each(['log', 'warn', 'debug', 'verbose'] as const)(
    'should write the %s level',
    (level) => {
      const spy = jest.spyOn(logger as any, 'write').mockResolvedValue(null);
      logger[level]('message', 'Context');
      expect(spy).toHaveBeenCalledWith(level, 'message', 'Context');
    },
  );

  it('should write the error level without its stack trace', () => {
    const spy = jest.spyOn(logger as any, 'write').mockResolvedValue(null);
    logger.error('message', 'stack', 'Context');
    expect(spy).toHaveBeenCalledWith('error', 'message', 'Context');
  });
});
