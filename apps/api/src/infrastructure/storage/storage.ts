import { config, type Config } from '../../config/env.js';
import { LocalFileStorage } from './local-storage.js';

/**
 * Where uploaded and generated files live (DTR spreadsheets, receipts, payslip PDFs), addressed by
 * a key like "dtr/2026-10-A/<uuid>.xlsx". Code depends on this interface only, so another backend
 * (an S3-compatible bucket, for example) is a new class plus a case in createStorage.
 */
export interface FileStorage {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
}

/** Builds the storage backend named by STORAGE_DRIVER. */
export function createStorage(cfg: Pick<Config, 'STORAGE_DRIVER' | 'LOCAL_STORAGE_DIR'>): FileStorage {
  switch (cfg.STORAGE_DRIVER) {
    case 'local':
      return new LocalFileStorage(cfg.LOCAL_STORAGE_DIR);
  }
}

/** The application's file storage. */
export const fileStorage: FileStorage = createStorage(config);
