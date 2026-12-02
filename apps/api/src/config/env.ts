import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import dotenv from 'dotenv';

const candidates = [
  resolve(process.cwd(), '.env'),
  resolve(process.cwd(), '../../.env'),
];

if (process.env.NODE_ENV !== 'production') {
  for (const path of candidates) {
    if (existsSync(path)) dotenv.config({path, override: false});
  }
}
