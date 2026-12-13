import {
  Controller,
  Get,
  Post,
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
  ApiBody,
  ApiOkResponse,
  ApiCreatedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { JwtPayload, UserRole } from '@infaq/types';

import { AdminMessagesService } from './admin-messages.service';
import {
  PreviewAdminMessageAudienceDto,
  QueryAdminMessagesDto,
  SendAdminMessageDto,
} from './dto/admin-message.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AdminIdentityGuard } from '../auth/guards/admin-identity.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ClientInfo } from '../../common/decorators/client-info.decorator';

@ApiTags('Admin')
@Controller('admin/messages')
@UseGuards(JwtAuthGuard, AdminIdentityGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@ApiBearerAuth('access-token')
export class AdminMessagesController {
  constructor(private readonly service: AdminMessagesService) {}

  @Post('preview-count')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Preview total recipient count (registered + deduplicated guest donors) for an audience',
  })
  @ApiBody({ type: PreviewAdminMessageAudienceDto })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: { recipientCount: 42, registeredCount: 30, guestCount: 12 },
      },
    },
  })
  previewAudience(@Body() dto: PreviewAdminMessageAudienceDto) {
    return this.service.previewAudience(dto);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({
    summary: 'Send an email to selected users or an audience (donors, campaigners, everyone)',
  })
  @ApiBody({ type: SendAdminMessageDto })
  @ApiCreatedResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          audience: 'SELECTED',
          recipientCount: 2,
          message: 'Email queued for 2 recipient(s).',
        },
      },
    },
  })
  send(
    @CurrentUser() admin: JwtPayload,
    @Body() dto: SendAdminMessageDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.service.send(admin.sub, dto, clientInfo);
  }

  @Get()
  @ApiOperation({ summary: 'History of emails sent by admins' })
  @ApiOkResponse({ description: 'Paginated list, newest first' })
  list(@Query() query: QueryAdminMessagesDto) {
    return this.service.list(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get one sent email, including its full body' })
  getOne(@Param('id') id: string) {
    return this.service.getOne(id);
  }
}
