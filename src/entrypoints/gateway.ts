import { handleFatal, run } from './run.js';

run('gateway').catch(handleFatal);
