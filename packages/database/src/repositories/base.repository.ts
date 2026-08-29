/**
 * @propfirm/database - Minimal Base Repository Interface
 * Kept intentionally minimal to avoid bloated god-object abstractions.
 */

export interface BaseRepository<TEntity, TId> {
  findById(id: TId): Promise<TEntity | null>;
  create(data: Partial<TEntity>): Promise<TEntity>;
  update(id: TId, data: Partial<TEntity>): Promise<TEntity>;
  delete(id: TId): Promise<boolean>;
}
