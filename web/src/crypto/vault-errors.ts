/** What a write to the vault is refused with, apart from the rest: the session's callers and its delegation half both tell these by their class. */

/** The object changed on another device since it was read; read it again and redo the change. */
export class ConflictError extends Error {
  constructor() {
    super('this object changed elsewhere');
    this.name = 'ConflictError';
  }
}

export class VaultFullError extends Error {
  constructor() {
    super('the vault is full');
    this.name = 'VaultFullError';
  }
}
