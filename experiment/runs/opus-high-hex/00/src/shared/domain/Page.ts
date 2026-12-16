/** Параметры постраничной выборки, используемые в интерфейсах репозиториев. */
export interface Page {
  readonly limit: number;
  readonly offset: number;
}
