import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import * as backupIo from 'dexie-export-import';

if (typeof globalThis.structuredClone !== 'function') {
  globalThis.structuredClone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
}
import { athenaDb } from '../../database/AthenaDb';
import { createMessage } from '../../testUtils';
import { DEFAULT_MODELS, getLegacyBuiltInAttribution } from '../../types/provider';
import { rollupAnalytics } from '../analyticsRollupService';
import { BackupService } from '../backupService';

interface DexieDump {
  formatName: string;
  formatVersion: number;
  data: {
    databaseName: string;
    databaseVersion: number;
    tables: { name: string; schema: string; rowCount: number }[];
    data: { tableName: string; inbound: boolean; rows: Record<string, unknown>[] }[];
  };
}

function readBlobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (): void => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = (): void => reject(reader.error);
    reader.readAsText(blob);
  });
}

function backupFile(blob: Blob): File {
  const file = new File([blob], 'restore-backup.json', { type: 'application/json' });
  Object.defineProperty(file, 'text', { value: (): Promise<string> => readBlobText(blob) });
  return file;
}

describe('BackupService staged restore integration', () => {
  afterAll(async () => {
    athenaDb.close();
    await new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase(athenaDb.name);
      request.onsuccess = (): void => resolve();
      request.onerror = (): void => resolve();
      request.onblocked = (): void => resolve();
    });
  });

  it('atomically replaces live rows with fully staged backup rows', async () => {
    await athenaDb.messages.clear();
    await athenaDb.messages.add(createMessage({ id: 'old', topicId: 'topic-1', content: 'Old row' }));

    await athenaDb.messages.clear();
    await athenaDb.messages.add(createMessage({ id: 'imported', topicId: 'topic-1', content: 'Imported row' }));
    const newBackup = await backupIo.exportDB(athenaDb, { prettyJson: true });

    await athenaDb.messages.clear();
    await athenaDb.messages.add(createMessage({ id: 'live', topicId: 'topic-1', content: 'Live row' }));

    await BackupService.restoreBackup(backupFile(newBackup));

    const rows = await athenaDb.messages.toArray();
    expect(rows.map(({ id }) => id)).toEqual(['imported']);
  });

  it('BAK-04 preserves post-snapshot writes when the atomic replacement aborts after clearing', async () => {
    // Staging accepts this backup's out-of-line keys, but the live messages
    // table requires an inline id. Import therefore fails inside the live
    // transaction, after all clears, using real IndexedDB rollback behavior.
    const source = new Dexie(`${athenaDb.name}-invalid-restore`);
    source.version(athenaDb.verno).stores({ messages: '++' });
    await source.table('messages').add({ content: 'Missing inline id' });
    const newBackup = await backupIo.exportDB(source);
    await source.delete();
    await athenaDb.messages.clear();
    await athenaDb.messages.add(createMessage({ id: 'original', topicId: 'topic-1' }));

    const realExport = backupIo.exportDB;
    const exportSpy = jest.spyOn(backupIo, 'exportDB').mockImplementationOnce(async (db, options): Promise<Blob> => {
      const snapshot = await realExport(db, options);
      await athenaDb.messages.add(createMessage({ id: 'post-snapshot', topicId: 'topic-1' }));
      return snapshot;
    });
    const importSpy = jest.spyOn(backupIo, 'importDB');
    try {
      await expect(BackupService.restoreBackup(backupFile(newBackup))).rejects.toThrow('DataError');

      expect(importSpy).toHaveBeenCalledTimes(1);
      expect(exportSpy).toHaveBeenCalledTimes(1);
      expect((await athenaDb.messages.toArray()).map(({ id }) => id).sort()).toEqual(['original', 'post-snapshot']);
    } finally {
      importSpy.mockRestore();
      exportSpy.mockRestore();
    }
  });
});

describe('BackupService backups from other schema versions', () => {
  const builtInModelId = DEFAULT_MODELS[0].apiModelId;
  const expectedAttribution = getLegacyBuiltInAttribution(builtInModelId);
  let createObjectURL: jest.Mock<string, [Blob]>;
  let anchorClick: jest.SpiedFunction<typeof HTMLAnchorElement.prototype.click>;
  const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');

  /**
   * Exports the live database, then rewrites the file so it looks like an export
   * made by another schema version. `edit` reshapes tables that differ there.
   */
  async function exportAsVersion(databaseVersion: number, edit?: (dump: DexieDump) => void): Promise<File> {
    const dump = JSON.parse(await readBlobText(await backupIo.exportDB(athenaDb))) as DexieDump;
    dump.data.databaseVersion = databaseVersion;
    edit?.(dump);
    return backupFile(new Blob([JSON.stringify(dump)], { type: 'application/json' }));
  }

  /** A message as the previous schema version stored it: no provider attribution yet. */
  async function seedLegacyMessage(): Promise<void> {
    await athenaDb.messages.clear();
    const legacy = createMessage({ id: 'legacy', topicId: 'topic-1', type: 'assistant', model: builtInModelId });
    expect(legacy.providerName).toBeUndefined();
    await athenaDb.messages.add(legacy);
  }

  async function stagingDatabaseNames(): Promise<string[]> {
    return (await Dexie.getDatabaseNames()).filter((name) => name.startsWith('athena_restore_staging_'));
  }

  beforeAll(async () => {
    await athenaDb.open();
    expect(expectedAttribution).not.toBeNull();
  });

  beforeEach(() => {
    createObjectURL = jest.fn((_blob: Blob): string => 'blob:test-url');
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: jest.fn() });
    anchorClick = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation((): void => undefined);
  });

  afterEach(() => {
    anchorClick.mockRestore();
    if (originalCreateObjectURL) Object.defineProperty(URL, 'createObjectURL', originalCreateObjectURL);
    else Reflect.deleteProperty(URL, 'createObjectURL');
    if (originalRevokeObjectURL) Object.defineProperty(URL, 'revokeObjectURL', originalRevokeObjectURL);
    else Reflect.deleteProperty(URL, 'revokeObjectURL');
  });

  afterAll(async () => {
    athenaDb.close();
    await Dexie.delete(athenaDb.name);
  });

  it('restores a backup made before the attribution backfill and upgrades its rows', async () => {
    await seedLegacyMessage();
    // Version 23 added the provider attribution backfill.
    const olderBackup = await exportAsVersion(22);
    await athenaDb.messages.clear();
    await athenaDb.messages.add(createMessage({ id: 'live', topicId: 'topic-1' }));

    await BackupService.restoreBackup(olderBackup);

    const rows = await athenaDb.messages.toArray();
    expect(rows.map(({ id }) => id)).toEqual(['legacy']);
    // The v23 migration ran on the staged copy before it replaced the live rows.
    expect(rows[0]).toMatchObject({ ...expectedAttribution });
    expect(await stagingDatabaseNames()).toEqual([]);
  });

  it('restores a backup from before a table existed', async () => {
    await seedLegacyMessage();
    // Version 21 had no palette library table.
    const olderBackup = await exportAsVersion(21, (dump) => {
      dump.data.tables = dump.data.tables.filter(({ name }) => name !== 'pixelPalettes');
      dump.data.data = dump.data.data.filter(({ tableName }) => tableName !== 'pixelPalettes');
    });
    await athenaDb.messages.clear();

    await BackupService.restoreBackup(olderBackup);

    const rows = await athenaDb.messages.toArray();
    expect(rows.map(({ id }) => id)).toEqual(['legacy']);
    expect(rows[0]).toMatchObject({ ...expectedAttribution });
    expect(await athenaDb.pixelPalettes.count()).toBe(0);
    expect(await stagingDatabaseNames()).toEqual([]);
  });

  it('restores a backup made by the previous schema version, before saved Mermaid diagrams', async () => {
    await athenaDb.messages.clear();
    await athenaDb.messages.add(createMessage({ id: 'previous', topicId: 'topic-1' }));
    // Version 23 had no mermaidDiagrams table.
    const olderBackup = await exportAsVersion(athenaDb.verno - 1, (dump) => {
      dump.data.tables = dump.data.tables.filter(({ name }) => name !== 'mermaidDiagrams');
      dump.data.data = dump.data.data.filter(({ tableName }) => tableName !== 'mermaidDiagrams');
    });
    await athenaDb.messages.clear();
    await athenaDb.mermaidDiagrams.put({
      id: 'live-diagram',
      name: 'Live',
      definition: 'graph TD',
      createdOn: '2026-01-01T00:00:00.000Z',
      updatedOn: '2026-01-01T00:00:00.000Z',
    });

    await BackupService.restoreBackup(olderBackup);

    expect((await athenaDb.messages.toArray()).map(({ id }) => id)).toEqual(['previous']);
    expect(await athenaDb.mermaidDiagrams.count()).toBe(0);
    expect(await stagingDatabaseNames()).toEqual([]);
  });

  it('merges a backup made before the attribution backfill, upgraded, next to the live rows', async () => {
    await seedLegacyMessage();
    const olderBackup = await exportAsVersion(22);
    await athenaDb.messages.clear();
    await athenaDb.messages.add(createMessage({ id: 'live', topicId: 'topic-1', content: 'Live row' }));

    await BackupService.mergeBackup(olderBackup);

    const rows = await athenaDb.messages.orderBy('id').toArray();
    expect(rows.map(({ id }) => id)).toEqual(['legacy', 'live']);
    expect(rows[0]).toMatchObject({ ...expectedAttribution });
    expect(rows[1].content).toBe('Live row');
    expect(await stagingDatabaseNames()).toEqual([]);
  });

  it('merge overwrites a live row that has the same id as a backup row', async () => {
    await athenaDb.messages.clear();
    await athenaDb.messages.add(createMessage({ id: 'shared', topicId: 'topic-1', content: 'From backup' }));
    const backup = await exportAsVersion(athenaDb.verno);
    await athenaDb.messages.clear();
    await athenaDb.messages.bulkAdd([
      createMessage({ id: 'shared', topicId: 'topic-1', content: 'Live copy' }),
      createMessage({ id: 'live-only', topicId: 'topic-1', content: 'Live only' }),
    ]);

    await BackupService.mergeBackup(backup);

    const rows = await athenaDb.messages.orderBy('id').toArray();
    expect(rows.map(({ id, content }) => [id, content])).toEqual([
      ['live-only', 'Live only'],
      ['shared', 'From backup'],
    ]);
  });

  it.each(['restoreBackup', 'mergeBackup'] as const)(
    '%s rejects a backup from a newer app before exporting or downloading anything',
    async (operation) => {
      await athenaDb.messages.clear();
      await athenaDb.messages.add(createMessage({ id: 'from-the-future', topicId: 'topic-1' }));
      const newerBackup = await exportAsVersion(athenaDb.verno + 1);
      await athenaDb.messages.clear();
      await athenaDb.messages.add(createMessage({ id: 'live', topicId: 'topic-1' }));

      const exportSpy = jest.spyOn(backupIo, 'exportDB');
      const importSpy = jest.spyOn(backupIo, 'importDB');
      try {
        await expect(BackupService[operation](newerBackup)).rejects.toThrow(/newer version of Athena.*update/i);

        expect(exportSpy).not.toHaveBeenCalled();
        expect(importSpy).not.toHaveBeenCalled();
        expect(createObjectURL).not.toHaveBeenCalled();
        expect(anchorClick).not.toHaveBeenCalled();
        expect((await athenaDb.messages.toArray()).map(({ id }) => id)).toEqual(['live']);
      } finally {
        importSpy.mockRestore();
        exportSpy.mockRestore();
      }
    },
  );

  it('deletes the staging database when the backup cannot be staged', async () => {
    await athenaDb.messages.clear();
    await athenaDb.messages.add(createMessage({ id: 'broken', topicId: 'topic-1' }));
    // A row without its primary key is rejected while the staging copy is being filled.
    const brokenBackup = await exportAsVersion(athenaDb.verno, (dump) => {
      for (const table of dump.data.data) {
        if (table.tableName === 'messages') table.rows = [{ content: 'No id' }];
      }
    });
    await athenaDb.messages.clear();
    await athenaDb.messages.add(createMessage({ id: 'live', topicId: 'topic-1' }));

    // The importer keeps its half-filled staging connection to itself when it
    // fails, so deleting the database by name makes Dexie close that connection
    // and say so.
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation((): void => undefined);
    try {
      await expect(BackupService.restoreBackup(brokenBackup)).rejects.toThrow();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringMatching(/^Another connection wants to delete database 'athena_restore_staging_/),
      );
    } finally {
      warnSpy.mockRestore();
    }

    expect((await athenaDb.messages.toArray()).map(({ id }) => id)).toEqual(['live']);
    expect(await stagingDatabaseNames()).toEqual([]);
  });
});

describe('BackupService merge and analytics history', () => {
  const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
  let anchorClick: jest.SpiedFunction<typeof HTMLAnchorElement.prototype.click>;

  function spendMessage(id: string, day: string, totalCost: number): ReturnType<typeof createMessage> {
    return createMessage({
      id,
      topicId: 'topic-1',
      type: 'assistant',
      model: 'merge-test-model',
      providerName: 'Merge Test Provider',
      created: `${day}T10:00:00.000Z`,
      promptTokens: 10,
      completionTokens: 5,
      totalCost,
    });
  }

  beforeAll(async () => {
    await athenaDb.open();
  });

  beforeEach(async () => {
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: jest.fn((_blob: Blob): string => 'blob:test-url'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: jest.fn() });
    anchorClick = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation((): void => undefined);
    await Promise.all(athenaDb.tables.map((table) => table.clear()));
  });

  afterEach(() => {
    anchorClick.mockRestore();
    if (originalCreateObjectURL) Object.defineProperty(URL, 'createObjectURL', originalCreateObjectURL);
    else Reflect.deleteProperty(URL, 'createObjectURL');
    if (originalRevokeObjectURL) Object.defineProperty(URL, 'revokeObjectURL', originalRevokeObjectURL);
    else Reflect.deleteProperty(URL, 'revokeObjectURL');
  });

  afterAll(async () => {
    athenaDb.close();
    await Dexie.delete(athenaDb.name);
  });

  it('does not double-count live days that the merged backup does not hold', async () => {
    // The backup is taken when only day 1 exists and has been rolled up.
    await athenaDb.messages.add(spendMessage('day-1', '2026-03-01', 1));
    await rollupAnalytics();
    const backup = backupFile(await backupIo.exportDB(athenaDb));

    // The live database then gains days 2 and 3.
    await athenaDb.messages.bulkAdd([spendMessage('day-2', '2026-03-02', 2), spendMessage('day-3', '2026-03-03', 4)]);
    await rollupAnalytics();
    const before = await athenaDb.analyticsSnapshots.orderBy('date').toArray();
    expect(before.map(({ date, cost }) => [date, cost])).toEqual([
      ['2026-03-01', 1],
      ['2026-03-02', 2],
      ['2026-03-03', 4],
    ]);

    await BackupService.mergeBackup(backup);
    await rollupAnalytics();

    expect(await athenaDb.analyticsSnapshots.orderBy('date').toArray()).toEqual(before);
  });

  it('adds records that only the backup holds exactly once', async () => {
    await athenaDb.messages.bulkAdd([
      spendMessage('shared', '2026-03-01', 1),
      spendMessage('backup-only', '2026-03-05', 8),
    ]);
    await rollupAnalytics();
    const backup = backupFile(await backupIo.exportDB(athenaDb));

    // This device never had the backup-only record, and has a day of its own.
    await Promise.all(athenaDb.tables.map((table) => table.clear()));
    await athenaDb.messages.bulkAdd([
      spendMessage('shared', '2026-03-01', 1),
      spendMessage('live-only', '2026-03-02', 2),
    ]);
    await rollupAnalytics();

    await BackupService.mergeBackup(backup);
    await rollupAnalytics();

    const after = await athenaDb.analyticsSnapshots.orderBy('date').toArray();
    expect(after.map(({ date, cost, messageCount }) => [date, cost, messageCount])).toEqual([
      ['2026-03-01', 1, 1],
      ['2026-03-02', 2, 1],
      ['2026-03-05', 8, 1],
    ]);
  });

  it('does not import operation leases from the backup', async () => {
    await athenaDb.operationLeases.add({
      id: 'lease-from-backup',
      topicId: 'topic-1',
      owner: 'other-tab',
      expiresAt: Date.now() + 60_000,
    });
    const backup = backupFile(await backupIo.exportDB(athenaDb));
    await athenaDb.operationLeases.clear();

    await BackupService.mergeBackup(backup);

    expect(await athenaDb.operationLeases.count()).toBe(0);
  });
});
