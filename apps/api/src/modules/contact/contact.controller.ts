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
  ApiOkResponse,
  ApiCreatedResponse,
  ApiBearerAuth,
  ApiQuery,
  ApiBody,
} from '@nestjs/swagger';
import { ContactMessageStatus } from '@prisma/client';
import { Throttle } from '@nestjs/throttler';

import { ContactService } from './contact.service';
import { CreateContactDto, ReplyContactDto } from './dto/contact.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AdminIdentityGuard } from '../auth/guards/admin-identity.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { JwtPayload, UserRole } from '@infaq/types';

// ── Public route ──────────────────────────────────────────────────────────────

@ApiTags('Contact')
@Controller('contact')
@UseGuards(JwtAuthGuard)
export class ContactController {
  constructor(private readonly contactService: ContactService) {}

  @Public()
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 3, ttl: 300000 } })
  @ApiOperation({ summary: 'Submit a contact us message' })
  @ApiBody({ type: CreateContactDto })
  @ApiCreatedResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          message: 'Your message has been sent. We will get back to you soon.',
        },
      },
    },
  })
  submit(@Body() dto: CreateContactDto, @ClientInfo() clientInfo: ClientInfo) {
    return this.contactService.submit(dto, clientInfo);
  }
}

// ── Admin routes ──────────────────────────────────────────────────────────────

@ApiTags('Admin')
@Controller('admin/contact')
@UseGuards(JwtAuthGuard, AdminIdentityGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@ApiBearerAuth('access-token')
export class AdminContactController {
  constructor(private readonly contactService: ContactService) {}

  @Get()
  @ApiOperation({ summary: 'List all contact messages' })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 20 })
  @ApiQuery({ name: 'status', required: false, enum: ContactMessageStatus })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          items: [
            {
              id: 'cuid_example',
              name: 'Yusuf Abdullahi',
              email: 'yusuf@example.com',
              subject: 'Question about my donation refund',
              status: 'UNREAD',
              createdAt: '2026-06-30T12:00:00.000Z',
            },
          ],
          total: 5,
          page: 1,
          limit: 20,
        },
      },
    },
  })
  listAll(
    @Query('page') page = 1,
    @Query('limit') limit = 20,
    @Query('status') status?: ContactMessageStatus,
  ) {
    return this.contactService.listAll(Number(page), Number(limit), status);
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Get unread contact message count (for dashboard badge)' })
  @ApiOkResponse({
    schema: { example: { success: true, data: { count: 3 } } },
  })
  getUnreadCount() {
    return this.contactService.getUnreadCount();
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a single contact message (auto-marks as READ)' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          name: 'Yusuf Abdullahi',
          email: 'yusuf@example.com',
          subject: 'Question about my donation refund',
          message: 'I made a donation last week and I would like to...',
          status: 'READ',
          replyMessage: null,
          repliedAt: null,
          repliedBy: null,
          createdAt: '2026-06-30T12:00:00.000Z',
        },
      },
    },
  })
  getOne(@Param('id') id: string) {
    return this.contactService.getOne(id);
  }

  @Post(':id/reply')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reply to a contact message — sends email to sender + marks REPLIED' })
  @ApiBody({ type: ReplyContactDto })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          status: 'REPLIED',
          repliedAt: '2026-06-30T13:00:00.000Z',
        },
      },
    },
  })
  reply(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @Body() dto: ReplyContactDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.contactService.reply(id, admin.sub, dto, clientInfo);
  }
}
