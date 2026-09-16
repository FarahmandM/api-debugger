import type { AxiosInstance, InternalAxiosRequestConfig, AxiosResponse } from 'axios';
import { DebugOptions, LogData } from '../core/types.js';
import { redactHeaders, redactBody } from '../core/redactor.js';
import chalk from 'chalk';

export function createDebugAxios(
  axiosInstance: AxiosInstance,
  options: DebugOptions = {}
): AxiosInstance {
  const shouldRedact = options.redact !== false;
  const verbose = options.verbose ?? false;

  axiosInstance.interceptors.request.use((config: InternalAxiosRequestConfig) => {
    (config as any).__startTime = performance.now();
    return config;
  });

  axiosInstance.interceptors.response.use(
    (response: AxiosResponse) => {
      logAxiosResponse(response, options, shouldRedact, verbose);
      return response;
    },
    (error) => {
      if (error.response) {
        logAxiosResponse(error.response, options, shouldRedact, verbose);
      }
      return Promise.reject(error);
    }
  );

  return axiosInstance;
}

function logAxiosResponse(
  response: AxiosResponse,
  options: DebugOptions,
  shouldRedact: boolean,
  verbose: boolean
): void {
  const config = response.config as any;
  const startTime = config.__startTime || performance.now();
  const duration = Math.round(performance.now() - startTime);

  let requestBody: unknown;
  if (config.data) {
    try {
      requestBody = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
    } catch {
      requestBody = config.data;
    }
  }

  const logData: LogData = {
    request: {
      method: (config.method || 'GET').toUpperCase(),
      url: `${config.baseURL || ''}${config.url || ''}`,
      headers: config.headers ? Object.fromEntries(
        Object.entries(config.headers).filter(([, v]) => typeof v === 'string')
      ) as Record<string, string> : {},
      body: requestBody,
    },
    response: {
      status: response.status,
      statusText: response.statusText || '',
      headers: response.headers ? Object.fromEntries(
        Object.entries(response.headers).filter(([, v]) => typeof v === 'string')
      ) as Record<string, string> : {},
      body: response.data,
    },
    duration,
    timestamp: new Date(),
  };

  if (shouldRedact) {
    logData.request.headers = redactHeaders(logData.request.headers);
    logData.response.headers = redactHeaders(logData.response.headers);
    if (logData.request.body) logData.request.body = redactBody(logData.request.body);
    if (logData.response.body) logData.response.body = redactBody(logData.response.body);
  }

  if (options.logger) {
    options.logger(logData);
  } else {
    console.log(chalk.cyan(`${logData.request.method} ${logData.request.url}`));
    const statusColor = logData.response.status >= 400 ? chalk.red : chalk.green;
    console.log(statusColor(`← ${logData.response.status} ${logData.response.statusText}`));
    console.log(chalk.yellow(`Duration: ${logData.duration}ms\n`));
  }
}