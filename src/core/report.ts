import { DebugOptions, LogData } from './types.js';
import { redactLog } from './redactor.js';
import { Logger } from './logger.js';
import { exportToJson } from './history.js';

/**
 * Shared tail of every integration: redact, hand to the custom logger (or
 * print), and append to the export file. Never throws: a failing logger or
 * export must not break the host application.
 */
export async function report(data: LogData, options: DebugOptions): Promise<void> {
  const finalData = options.redact === false ? data : redactLog(data);

  try {
    if (options.logger) {
      options.logger(finalData);
    } else {
      new Logger(options.verbose ?? false).log(finalData, false);
    }
  } catch (err) {
    console.error('[api-debugger] logger failed:', err);
  }

  if (options.exportJson) {
    try {
      await exportToJson(finalData, options.exportJson);
    } catch (err) {
      console.error(`[api-debugger] could not write ${options.exportJson}:`, err);
    }
  }
}
