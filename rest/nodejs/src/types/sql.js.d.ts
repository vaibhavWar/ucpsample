declare module "sql.js" {
  export interface BindParams {
    [key: string]: unknown;
  }

  export interface QueryExecResult {
    columns: string[];
    values: unknown[][];
  }

  export class Statement {
    bind(params?: unknown[] | BindParams): boolean;
    step(): boolean;
    getAsObject(params?: unknown[] | BindParams): Record<string, unknown>;
    free(): void;
  }

  export class Database {
    constructor(data?: ArrayLike<number> | Buffer);
    run(sql: string, params?: unknown[] | BindParams): this;
    exec(sql: string, params?: unknown[] | BindParams): QueryExecResult[];
    getRowsModified(): number;
    prepare(sql: string, params?: unknown[] | BindParams): Statement;
    close(): void;
  }

  export interface SqlJsStatic {
    Database: typeof Database;
  }

  export default function initSqlJs(config?: { locateFile?: (file: string) => string }): Promise<SqlJsStatic>;
}
