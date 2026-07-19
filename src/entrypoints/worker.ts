import { handleFatal, run } from './run.js';

run('tts-worker').catch(handleFatal);
