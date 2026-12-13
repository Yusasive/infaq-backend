import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiOkResponse,
  ApiNoContentResponse,
  ApiParam,
} from '@nestjs/swagger';

import { NotificationsService } from './notifications.service';
import { QueryNotificationsDto } from './dto/query-notifications.dto';
import { UpdateNotificationPreferencesDto } from './dto/update-preferences.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { JwtPayload } from '@infaq/types';

@ApiTags('Notifications')
@Controller()
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('access-token')
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  // ── One-click email unsubscribe (works for both guests and registered donors) ──

  @Public()
  @Get('notifications/unsubscribe')
  @ApiOperation({ summary: 'One-click email unsubscribe via signed token (guest & donor safe)' })
  unsubscribeGet(@Query('token') token: string) {
    return this.notificationsService.unsubscribeByToken(token);
  }

  @Public()
  @Post('notifications/unsubscribe')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'RFC 8058 one-click List-Unsubscribe-Post endpoint' })
  unsubscribePost(@Query('token') token: string) {
    return this.notificationsService.unsubscribeByToken(token);
  }

  @Get('me/notifications')
  @ApiOperation({ summary: "List authenticated user's in-app notifications (paginated)" })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: [
          {
            id: 'clxxx',
            type: 'DONATION_RECEIVED',
            title: 'New donation received',
            body: 'Someone donated ₦5,000 to your campaign "Feed the Orphans"',
            metadata: { campaignId: 'clyyy', donationId: 'clzzz' },
            isRead: false,
            readAt: null,
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        meta: { page: 1, limit: 20, total: 42, totalPages: 3 },
      },
    },
  })
  getMyNotifications(@CurrentUser() user: JwtPayload, @Query() query: QueryNotificationsDto) {
    return this.notificationsService.getMyNotifications(
      user.sub,
      query.page ?? 1,
      query.limit ?? 20,
      query.unreadOnly ?? false,
    );
  }

  @Get('me/notifications/count')
  @ApiOperation({ summary: 'Get unread notification count (for badge display)' })
  @ApiOkResponse({ schema: { example: { success: true, data: { count: 7 } } } })
  getUnreadCount(@CurrentUser() user: JwtPayload) {
    return this.notificationsService.getUnreadCount(user.sub);
  }

  @Patch('me/notifications/read-all')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark all notifications as read' })
  @ApiOkResponse({ schema: { example: { success: true, data: { updated: 5 } } } })
  markAllAsRead(@CurrentUser() user: JwtPayload) {
    return this.notificationsService.markAllAsRead(user.sub);
  }

  @Patch('me/notifications/:id/read')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Mark a single notification as read' })
  @ApiParam({ name: 'id', description: 'Notification ID' })
  @ApiNoContentResponse()
  async markAsRead(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    await this.notificationsService.markAsRead(user.sub, id);
  }

  @Delete('me/notifications/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a notification' })
  @ApiParam({ name: 'id', description: 'Notification ID' })
  @ApiNoContentResponse()
  async deleteNotification(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    await this.notificationsService.deleteNotification(user.sub, id);
  }

  // ── Preferences ───────────────────────────────────────────────────────────

  @Get('me/notifications/preferences')
  @ApiOperation({ summary: "Get user's global notification preferences" })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: [
          { type: 'CAMPAIGN_UPDATE', enabled: true },
          { type: 'DONATION_RECEIPT', enabled: false },
        ],
      },
    },
  })
  getPreferences(@CurrentUser() user: JwtPayload) {
    return this.notificationsService.getPreferences(user.sub);
  }

  @Patch('me/notifications/preferences')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update global notification preferences' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: [
          { type: 'CAMPAIGN_UPDATE', enabled: true },
          { type: 'DONATION_RECEIPT', enabled: false },
        ],
      },
    },
  })
  updatePreferences(
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpdateNotificationPreferencesDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.notificationsService.upsertPreferences(user.sub, dto, clientInfo);
  }
}
