import { DebugOptions, LogData } from './types.js';
import { redactLog } from './redactor.js';
import { Logger } from './logger.js';
import { exportToJson } from './history.js';

/** The newest entries kept in an `exportJson` file, so a busy server can't grow it forever. */
export const DEFAULT_EXPORT_MAX_ENTRIES = 1000;

/**
 * Shared tail of every integration: redact, hand to the custom logger (or
 * print), and append to the export file. Never throws: a failing logger or
 * export must not break the host application.
 */
export async function report(data: LogData, options: DebugOptions): Promise<void> {
  let finalData: LogData;
  try {
    finalData = options.redact === false ? data : redactLog(data, options.redactFields);
  } catch (err) {
    console.error('[api-debugger] could not redact a log entry; it was dropped:', err);
    return;
  }

  try {
    if (options.logger) {
      // An async logger's rejection must not become an unhandled one in the app.
      await options.logger(finalData);
    } else {
      new Logger(options.verbose ?? false).log(finalData, false);
    }
  } catch (err) {
    console.error('[api-debugger] logger failed:', err);
  }

  if (options.exportJson) {
    try {
      await exportToJson(finalData, options.exportJson, options.exportMaxEntries ?? DEFAULT_EXPORT_MAX_ENTRIES);
    } catch (err) {
      console.error(`[api-debugger] could not write ${options.exportJson}:`, err);
    }
  }
}
