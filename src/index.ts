export { createDebugFetch } from './debugFetch';
export { Logger } from './logger';
export { redactHeaders, redactBody } from './redactor';
export * from './types';

import { createDebugFetch } from './debugFetch';
export default createDebugFetch();