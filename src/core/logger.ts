import chalk from 'chalk';
import { LogData } from './types.js';
import { redactHeaders, redactBody } from './redactor.js';

export class Logger {
  private verbose: boolean;

  constructor(verbose: boolean = false) {
    this.verbose = verbose;
  }

  log(data: LogData, redact: boolean = true): void {
    const { request, response, duration } = data;
    
    // request line
    console.log(chalk.cyan(`${request.method} ${request.url}`));
    
    // request headers
    const reqHeaders = redact ? redactHeaders(request.headers) : request.headers;
    console.log(chalk.gray('→ Headers:'));
    for (const [key, value] of Object.entries(reqHeaders)) {
      console.log(chalk.gray(`  ${key}: ${value}`));
    }
    
    // request body
    if (request.body) {
      const reqBody = redact ? redactBody(request.body) : request.body;
      const bodyStr = typeof reqBody === 'string' 
        ? reqBody 
        : JSON.stringify(reqBody, null, 2);
      
      console.log(chalk.gray('→ Body:'));
      console.log(chalk.gray(bodyStr));
    }
    
    console.log(); // empty line
    
    // response status
    const statusColor = response.status >= 400 ? chalk.red : chalk.green;
    console.log(statusColor(`← ${response.status} ${response.statusText}`));
    
    // response headers (verbose only)
    if (this.verbose) {
      const resHeaders = redact ? redactHeaders(response.headers) : response.headers;
      console.log(chalk.gray('← Headers:'));
      for (const [key, value] of Object.entries(resHeaders)) {
        console.log(chalk.gray(`  ${key}: ${value}`));
      }
    }
    
    // response body
    if (response.body && this.verbose) {
      const resBody = redact ? redactBody(response.body) : response.body;
      const bodyStr = typeof resBody === 'string' 
        ? resBody 
        : JSON.stringify(resBody, null, 2);
      
      console.log(chalk.gray('← Body:'));
      console.log(chalk.gray(bodyStr));
    }
    
    // duration
    console.log(chalk.yellow(`\nDuration: ${duration}ms`));
    console.log(); // final empty line
  }
}