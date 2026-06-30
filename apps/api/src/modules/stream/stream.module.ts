import { Global, Module, forwardRef } from '@nestjs/common';
import { EventBusService } from './event-bus.service';
import { UserStreamService } from './user-stream.service';
import { SseController } from './sse.controller';
import { UserStreamController } from './user-stream.controller';
import { FilesModule } from '../files/files.module';

@Global()
@Module({
  imports: [forwardRef(() => FilesModule)],
  controllers: [SseController, UserStreamController],
  providers: [EventBusService, UserStreamService],
  exports: [EventBusService, UserStreamService],
})
export class StreamModule {}
