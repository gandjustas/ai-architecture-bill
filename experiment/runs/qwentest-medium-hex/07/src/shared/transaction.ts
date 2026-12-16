export interface Transactor {
  run<T>(work: () => Promise<T>): Promise<T>;
}
