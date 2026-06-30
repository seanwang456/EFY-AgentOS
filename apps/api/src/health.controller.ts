import { Controller, Get } from '@nestjs/common';

@Controller('api')
export class HealthController {
  @Get('health')
  health() {
    return {
      status: 'ok',
      service: 'efy-api',
      version: '0.1.0',
      timestamp: new Date().toISOString(),
    };
  }
}
