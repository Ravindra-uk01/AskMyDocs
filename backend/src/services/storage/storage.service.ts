import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { env } from '../../config/env';

/**
 * Where original files live. Keys look like `<userId>/<documentId>/<versionId>.pdf`.
 * Files are never public: the API streams them to their owner after an ownership check.
 */
export interface StorageDriver {
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  /** Succeeds if the file is already gone. */
  delete(key: string): Promise<void>;
}

const KEY_PATTERN = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.pdf$/;

export const storageKey = (userId: string, documentId: string, versionId: string) =>
  `${userId}/${documentId}/${versionId}.pdf`;

/** Keys are built by us, but check anyway so a bug can never escape the storage folder. */
function assertSafeKey(key: string) {
  if (!KEY_PATTERN.test(key)) throw new Error(`Refusing unsafe storage key: ${key}`);
}

export class LocalStorageDriver implements StorageDriver {
  private readonly root: string;
  constructor(root: string) {
    this.root = path.resolve(root);
  }
  private file(key: string) {
    assertSafeKey(key);
    return path.join(this.root, ...key.split('/'));
  }
  async put(key: string, data: Buffer) {
    const file = this.file(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  }
  async get(key: string) {
    return readFile(this.file(key));
  }
  async delete(key: string) {
    await rm(this.file(key), { force: true });
  }
}

export class SupabaseStorageDriver implements StorageDriver {
  private readonly client;
  constructor(
    url: string,
    serviceRoleKey: string,
    private readonly bucket: string,
  ) {
    this.client = createClient(url, serviceRoleKey, { auth: { persistSession: false } });
  }
  async put(key: string, data: Buffer, contentType: string) {
    assertSafeKey(key);
    const { error } = await this.client.storage.from(this.bucket).upload(key, data, { contentType, upsert: false });
    if (error) throw new Error(`Storage upload failed: ${error.message}`);
  }
  async get(key: string) {
    assertSafeKey(key);
    const { data, error } = await this.client.storage.from(this.bucket).download(key);
    if (error || !data) throw new Error(`Storage download failed: ${error?.message ?? 'no data'}`);
    return Buffer.from(await data.arrayBuffer());
  }
  async delete(key: string) {
    assertSafeKey(key);
    const { error } = await this.client.storage.from(this.bucket).remove([key]);
    if (error) throw new Error(`Storage delete failed: ${error.message}`);
  }
}

let driver: StorageDriver | null = null;

export function getStorage(): StorageDriver {
  if (!driver) {
    driver =
      env.STORAGE_DRIVER === 'supabase'
        ? new SupabaseStorageDriver(env.SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!, env.SUPABASE_BUCKET)
        : new LocalStorageDriver(env.LOCAL_STORAGE_DIR);
  }
  return driver;
}

/** Tests only. */
export function setStorage(d: StorageDriver | null) {
  driver = d;
}
