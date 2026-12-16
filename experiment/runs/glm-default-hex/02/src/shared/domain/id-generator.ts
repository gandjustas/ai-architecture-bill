/**
 * Port for generating identifiers. The domain never generates ids itself;
 * the infrastructure adapter provides uuids (node:crypto).
 */

export interface IdGenerator {
  next(): string;
}
