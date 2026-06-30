/**
 * docs/v0.2/23-mcp-bridge.md §5 · v0.2.2 M15
 *
 * MCP bridge 模块。
 * - PR1 ✅ admin CRUD(McpAdminController + McpConfigService)
 * - PR2 ✅ client 连接池(McpBridgeService + tools/refresh 端点)
 * - PR3 ✅ Pi extension 转发(McpExtensionController + ExtensionTokenGuard 保护)
 * - PR4 ⬜ admin 设置页 UI(前端)
 *
 * DbModule 是 @Global,无需 imports;AdminGuard / ExtensionTokenGuard 本模块 self-provide。
 */
import { Module } from '@nestjs/common';
import { AdminGuard } from '../auth/admin.guard';
import { ExtensionTokenGuard } from '../memories/extension-token.guard';
import { McpAdminController } from './mcp-admin.controller';
import { McpConfigService } from './mcp-config.service';
import { McpBridgeService } from './mcp-bridge.service';
import { McpExtensionController } from './mcp-extension.controller';

@Module({
  controllers: [McpAdminController, McpExtensionController],
  providers: [
    McpConfigService,
    McpBridgeService,
    AdminGuard,
    ExtensionTokenGuard,
  ],
  exports: [McpConfigService, McpBridgeService],
})
export class McpModule {}
