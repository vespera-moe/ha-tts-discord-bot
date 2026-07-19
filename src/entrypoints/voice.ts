import { handleFatal, run } from './run.js';

run('voice').catch(handleFatal);
