import { Module, forwardRef } from '@nestjs/common';
import { FilesController } from './files.controller';
import { FilesService } from './files.service';
import { FileWatcherService } from './file-watcher.service';
import { EfyResourceService } from './efy-resource/efy-resource.service';
import { EfyResourceTrashService } from './efy-resource/trash.service';
import { WorkspaceAccessGuard } from '../auth/workspace-access.guard';
import { StreamModule } from '../stream/stream.module';
import { WorkspacesModule } from '../workspaces/workspaces.module';

@Module({
  imports: [forwardRef(() => StreamModule), WorkspacesModule],
  controllers: [FilesController],
  providers: [
    FilesService,
    FileWatcherService,
    EfyResourceService,
    EfyResourceTrashService,
    WorkspaceAccessGuard,
  ],
  exports: [FilesService, FileWatcherService, EfyResourceService, EfyResourceTrashService],
})
export class FilesModule {}
