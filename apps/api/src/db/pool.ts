import {AsyncLocalStorage} from 'node:async_hooks';
import pg, {type PoolClient, type QueryResult} from 'pg';
import '../config/env.js';

const {Pool} = pg;

const databasePool = new Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgresql://casebee:casebee@localhost:5432/casebee',
});

const transactionClient = new AsyncLocalStorage<PoolClient>();
let savepointId = 0;

function savepointClient(client: PoolClient): PoolClient {
  const name = `casebee_scope_${++savepointId}`;
  // Repository transactions must use savepoints so they cannot commit the outer import.
  return new Proxy(client, {
    get(target, property) {
      if (property === 'release') return () => {};
      if (property === 'query') {
        return (...args: unknown[]) => {
          const query = args[0];
          const text = typeof query === 'string' ? query
            : query && typeof query === 'object' && 'text' in query
              && !('submit' in query) ? query.text : undefined;
          const command = typeof text === 'string'
            ? /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;?\s*$/i.exec(text)?.[1].toUpperCase()
            : undefined;
          if (!command) return Reflect.apply(target.query, target, args);

          const run = async (): Promise<QueryResult> => {
            if (command === 'BEGIN') return target.query(`SAVEPOINT ${name}`);
            if (command === 'ROLLBACK') await target.query(`ROLLBACK TO SAVEPOINT ${name}`);
            return target.query(`RELEASE SAVEPOINT ${name}`);
          };
          const callback = args[args.length - 1];
          if (typeof callback === 'function') {
            void run().then(result => callback(null, result), error => callback(error));
            return;
          }
          return run();
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export const pool: pg.Pool = new Proxy(databasePool, {
  get(target, property) {
    if (property === 'query') {
      return (...args: unknown[]) => {
        const client = transactionClient.getStore() ?? target;
        return Reflect.apply(client.query, client, args);
      };
    }
    if (property === 'connect') {
      return (...args: unknown[]) => {
        const client = transactionClient.getStore();
        if (!client) return Reflect.apply(target.connect, target, args);
        const scopedClient = savepointClient(client);
        const callback = args[0];
        if (typeof callback === 'function') {
          queueMicrotask(() => callback(undefined, scopedClient, scopedClient.release));
          return;
        }
        return Promise.resolve(scopedClient);
      };
    }
    const value = Reflect.get(target, property, target);
    return typeof value === 'function' ? value.bind(target) : value;
  },
});

export async function withDatabaseTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const existing = transactionClient.getStore();
  const client = existing ? savepointClient(existing) : await databasePool.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    return await transactionClient.run(existing ?? client, async () => {
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    });
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    if (!existing) client.release(discard);
  }
}

export async function checkDatabase() {
  const startedAt = Date.now();
  await pool.query('SELECT 1');
  return {status: 'connected', latencyMs: Date.now() - startedAt};
}
