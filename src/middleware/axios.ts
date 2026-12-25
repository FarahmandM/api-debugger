import type { AxiosError, AxiosInstance, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { DebugOptions, LogData } from '../core/types.js';
import { normalizeHeaders } from '../core/headers.js';
import { toLoggableBody } from '../core/body.js';
import { getStatusText } from '../core/status.js';
import { report } from '../core/report.js';

const START = Symbol('apiDebuggerStart');
type TimedConfig = InternalAxiosRequestConfig & { [START]?: number };

/** The URL axios really requests: baseURL, params and custom serializers included. */
function buildUrl(axios: AxiosInstance, config: InternalAxiosRequestConfig): string {
  try {
    return axios.getUri(config);
  } catch {
    return config.url ?? '';
  }
}

function toLog(axios: AxiosInstance, config: TimedConfig, response?: AxiosResponse, error?: AxiosError): LogData {
  const start = config[START] ?? performance.now();
  const status = response?.status ?? 0;
  const data: LogData = {
    request: {
      method: (config.method ?? 'GET').toUpperCase(),
      url: buildUrl(axios, config),
      headers: normalizeHeaders(config.headers),
      body: toLoggableBody(config.data),
    },
    response: {
      status,
      statusText: response?.statusText || getStatusText(status),
      headers: normalizeHeaders(response?.headers),
      body: toLoggableBody(response?.data),
    },
    duration: Math.round(performance.now() - start),
    timestamp: new Date().toISOString(),
  };
  if (!response && error) data.error = error.code ? `${error.code}: ${error.message}` : error.message;
  return data;
}

/**
 * Adds logging interceptors to an axios instance and returns the same instance.
 *
 * @example
 * ```typescript
 * const api = createDebugAxios(axios.create({ baseURL: 'https://api.example.com' }), { verbose: true });
 * ```
 */
export function createDebugAxios(axiosInstance: AxiosInstance, options: DebugOptions = {}): AxiosInstance {
  axiosInstance.interceptors.request.use((config: TimedConfig) => {
    config[START] = performance.now();
    return config;
  });

  axiosInstance.interceptors.response.use(
    async (response: AxiosResponse) => {
      await report(toLog(axiosInstance, response.config as TimedConfig, response), options);
      return response;
    },
    async (error: AxiosError) => {
      if (error?.config) {
        await report(toLog(axiosInstance, error.config as TimedConfig, error.response, error), options);
      }
      return Promise.reject(error);
    }
  );

  return axiosInstance;
}

export default createDebugAxios;
