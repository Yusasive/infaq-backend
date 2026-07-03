import {
  Controller,
  Get,
  Post,
  Patch,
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
  ApiCreatedResponse,
  ApiQuery,
  ApiBody,
} from '@nestjs/swagger';
import { TicketCategory, TicketStatus } from '@prisma/client';

import { TicketsService } from './tickets.service';
import { CreateTicketDto, ResolveTicketDto } from './dto/ticket.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AdminIdentityGuard } from '../auth/guards/admin-identity.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { JwtPayload, UserRole } from '@infaq/types';

// ── User routes ───────────────────────────────────────────────────────────────

@ApiTags('Tickets')
@Controller('tickets')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('access-token')
export class TicketsController {
  constructor(private readonly ticketsService: TicketsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Raise a support ticket (e.g. refund request)' })
  @ApiBody({ type: CreateTicketDto })
  @ApiCreatedResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          category: 'REFUND',
          subject: 'Request for refund of donation INF-abc123',
          status: 'OPEN',
          createdAt: '2026-06-30T12:00:00.000Z',
        },
      },
    },
  })
  create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateTicketDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.ticketsService.create(user.sub, dto, clientInfo);
  }

  @Get('my')
  @ApiOperation({ summary: 'List my support tickets' })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 20 })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          items: [
            {
              id: 'cuid_example',
              category: 'REFUND',
              subject: 'Request for refund of donation INF-abc123',
              status: 'OPEN',
              createdAt: '2026-06-30T12:00:00.000Z',
            },
          ],
          total: 1,
          page: 1,
          limit: 20,
        },
      },
    },
  })
  getMyTickets(
    @CurrentUser() user: JwtPayload,
    @Query('page') page = 1,
    @Query('limit') limit = 20,
  ) {
    return this.ticketsService.getMyTickets(user.sub, Number(page), Number(limit));
  }

  @Get('my/:id')
  @ApiOperation({ summary: 'Get a single support ticket' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          category: 'REFUND',
          subject: 'Request for refund of donation INF-abc123',
          description: 'I would like a refund because...',
          status: 'OPEN',
          resolution: null,
          donation: { id: 'cuid_donation', amountKobo: 500000, currency: 'NGN' },
          createdAt: '2026-06-30T12:00:00.000Z',
        },
      },
    },
  })
  getMyTicket(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.ticketsService.getMyTicket(user.sub, id);
  }
}

// ── Admin routes ──────────────────────────────────────────────────────────────

@ApiTags('Admin')
@Controller('admin/tickets')
@UseGuards(JwtAuthGuard, AdminIdentityGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@ApiBearerAuth('access-token')
export class AdminTicketsController {
  constructor(private readonly ticketsService: TicketsService) {}

  @Get()
  @ApiOperation({ summary: 'List all support tickets with optional filters' })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 20 })
  @ApiQuery({ name: 'status', required: false, enum: TicketStatus })
  @ApiQuery({ name: 'category', required: false, enum: TicketCategory })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          items: [
            {
              id: 'cuid_example',
              category: 'REFUND',
              subject: 'Request for refund of donation INF-abc123',
              status: 'OPEN',
              user: { id: 'cuid_user', email: 'donor@example.com', firstName: 'Yusuf' },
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
    @Query('status') status?: TicketStatus,
    @Query('category') category?: TicketCategory,
  ) {
    return this.ticketsService.listAll(Number(page), Number(limit), status, category);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a single support ticket (admin view)' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          category: 'REFUND',
          subject: 'Request for refund of donation INF-abc123',
          description: 'I would like a refund because...',
          status: 'IN_REVIEW',
          resolution: null,
          user: { id: 'cuid_user', email: 'donor@example.com', firstName: 'Yusuf' },
          donation: {
            id: 'cuid_donation',
            amountKobo: 500000,
            currency: 'NGN',
            gatewayReference: 'INF-abc123',
          },
          resolvedBy: null,
          createdAt: '2026-06-30T12:00:00.000Z',
        },
      },
    },
  })
  getOne(@Param('id') id: string) {
    return this.ticketsService.getOne(id);
  }

  @Patch(':id/review')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark ticket as IN_REVIEW (assign to self)' })
  @ApiOkResponse({
    schema: { example: { success: true, data: { id: 'cuid_example', status: 'IN_REVIEW' } } },
  })
  markInReview(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.ticketsService.markInReview(id, admin.sub, clientInfo);
  }

  @Patch(':id/resolve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resolve a ticket with a resolution note' })
  @ApiBody({ type: ResolveTicketDto })
  @ApiOkResponse({
    schema: { example: { success: true, data: { id: 'cuid_example', status: 'RESOLVED' } } },
  })
  resolve(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @Body() dto: ResolveTicketDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.ticketsService.resolve(id, admin.sub, dto, clientInfo);
  }

  @Patch(':id/close')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Close a ticket' })
  @ApiOkResponse({
    schema: { example: { success: true, data: { id: 'cuid_example', status: 'CLOSED' } } },
  })
  close(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.ticketsService.close(id, admin.sub, clientInfo);
  }
}
