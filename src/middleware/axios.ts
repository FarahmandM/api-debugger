import type { AxiosInstance } from 'axios';
import { createDebugFetch } from '../debugFetch';
import { DebugOptions } from '../types';

export function createDebugAxios(
  axiosInstance: any,
  options: DebugOptions = {}
): any {
  const debugFetch = createDebugFetch(options);
  
  axiosInstance.interceptors.request.use(async (config: any) => {
    let body = config.data;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        // keep as string
      }
    }
    
    const url = `${config.baseURL || ''}${config.url || ''}`;
    const headers = { ...config.headers };
    const response = await debugFetch(url, {
      method: config.method?.toUpperCase() || 'GET',
      headers: headers as HeadersInit,
      body: config.data ? JSON.stringify(config.data) : undefined,
    });
    
    const data = await response.json();
    
    return {
      ...config,
      adapter: () => Promise.resolve({
        data,
        status: response.status,
        statusText: response.statusText,
        headers: Object.fromEntries(response.headers.entries()),
        config,
        request: {},
      }),
    };
  });
  
  return axiosInstance;
}