/**
 * Replaceable private document storage abstraction types.
 *
 * Designed so local disk storage (`.storage/documents/`) can be swapped cleanly
 * for private cloud object storage (e.g., GCS, S3) without changing route handlers.
 */

export interface StoredDocumentResult {
  storageKey: string;
  sizeBytes: number;
}

export interface IDocumentStorageProvider {
  readonly providerName: string;

  /**
   * Generates a unique, collision-safe, path-traversal-proof UUID storage key.
   */
  generateStorageKey(extension?: string): string;

  /**
   * Persists a document buffer under the provided storage key.
   */
  save(storageKey: string, buffer: Buffer): Promise<StoredDocumentResult>;

  /**
   * Reads a stored document buffer from private storage.
   */
  read(storageKey: string): Promise<Buffer>;

  /**
   * Deletes a stored document by key. Returns true if deleted, false if absent.
   */
  delete(storageKey: string): Promise<boolean>;

  /**
   * Checks whether a stored object exists.
   */
  exists(storageKey: string): Promise<boolean>;
}
