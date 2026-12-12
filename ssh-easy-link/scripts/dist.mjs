import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const production = fileURLToPath(new URL('../dist', import.meta.url));
export const runID = process.env.SSH_EASY_LINK_TEST_RUN;
if (runID && !/^check-[a-zA-Z0-9]{6}$/.test(runID)) throw new Error('验收目录名无效');
export const dist = runID ? path.join(production, runID) : production;
